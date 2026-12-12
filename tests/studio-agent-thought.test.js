import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  chooseLabelPlacement,
  CLOUD_LOBE_PIXELS,
  cloudShape,
  cleanThoughtText,
  createThoughtBody,
  LABEL_OFFSET_PIXELS,
  LABEL_SIZES,
  labelSizeFor,
  PARTIAL_CHARACTERS,
  summarizeThought,
  THOUGHT_LINGER_MILLISECONDS,
  THOUGHT_UPDATE_MILLISECONDS,
  VERBOSE_CHARACTERS,
} from '../src/studio-agent-thought.js';
import { assertAgentKind, hasOwnAgentMascot, registerAgentMascot, resolveAgentMascot, unregisterAgentMascot } from '../src/studio-agent-mascot.js';
import { createAgentCursorHandle, createAgentPresence, FLIGHT_INTERVAL_MILLISECONDS } from '../src/studio-agent-presence.js';
import { registeredStudioStyles } from '../src/studio-registry.js';

function makeFakeDocument({ reducedMotion = false } = {}) {
  const fakeElement = tagName => {
    const element = {
      tagName,
      className: '',
      dataset: {},
      style: { setProperty(name, value) { this[name] = value; } },
      children: [],
      attributes: {},
      glides: [],
      hidden: false,
      text: '',
      setAttribute(name, value) { this.attributes[name] = value; },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      get textContent() { return this.text; },
      set textContent(value) { this.text = String(value); },
      animate(keyframes, options) {
        const glide = { keyframes, options, cancel() { this.oncancel?.(); } };
        element.glides.push(glide);
        return glide;
      },
    };
    return element;
  };
  return {
    createElement: fakeElement,
    createElementNS: (namespace, tagName) => fakeElement(tagName),
    defaultView: { matchMedia: query => ({ matches: reducedMotion && query.includes('reduce') }), getComputedStyle: () => ({ getPropertyValue: () => '', transform: 'none' }) },
  };
}

function withFakeClock(body) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    body();
  } finally {
    mock.timers.reset();
  }
}

// A timer that a timer sets lands after the whole tick, so the clock moves in small steps.
function advance(milliseconds) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 10) {
    mock.timers.tick(Math.min(10, milliseconds - elapsed));
  }
}

function makeThoughtBody({ mode = 'partial', reducedMotion = false } = {}) {
  const state = { mode, dismissed: 0 };
  const thoughtBody = createThoughtBody(makeFakeDocument(), {
    readMode: () => state.mode,
    isReducedMotion: () => reducedMotion,
    onDismissed: () => { state.dismissed += 1; },
  });
  return { thoughtBody, state, line: thoughtBody.element.children[0].children[0], mark: thoughtBody.element.children[0].children[1] };
}

function makePresence({ viewportWidth = 800, viewportHeight = 600, positions = { hero: [100, 200, 10, 10] }, selectedNodeIds = [], reducedMotion = false } = {}) {
  const document = makeFakeDocument({ reducedMotion });
  const outlineOf = ([x, y, width, height]) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
  const controller = {
    viewportWidth,
    viewportHeight,
    selectedNodeIds,
    scene: { exportRecipe: () => ({ nodes: Object.keys(positions).map(id => ({ id })) }) },
    nodeOutline: nodeId => (positions[nodeId] ? outlineOf(positions[nodeId]) : null),
  };
  const presence = createAgentPresence(document, { controller, requestDraw() {}, isReducedMotion: () => reducedMotion });
  const pointer = presence.element;
  const [icon, label, thoughtElement] = pointer.children;
  const [head] = label.children;
  const [markSlot, nameTag] = head.children;
  return { presence, controller, pointer, icon, label, markSlot, nameTag, thoughtElement, line: thoughtElement.children[0].children[0], mark: thoughtElement.children[0].children[1] };
}

test('cleanThoughtText keeps only newest, printable, single spaced text and ignores what is not a string', () => {
  assert.equal(cleanThoughtText('  Checking\tthe\nlights\u0000\u0007  now  '), 'Checking the lights now');
  assert.equal(cleanThoughtText('a‮b​c d﻿e'), 'a b c d e', 'direction overrides, zero width and separators become spaces');
  assert.equal(cleanThoughtText(42), '');
  assert.equal(cleanThoughtText(null), '');
  const long = `${'x'.repeat(10000)} end`;
  assert.ok(cleanThoughtText(long).length <= 4000, 'only the newest words are kept');
  assert.ok(cleanThoughtText(long).endsWith('end'));
});

test('partial shows the last sentence or clause, cut with an ellipsis at about 32 characters', () => {
  assert.equal(summarizeThought('I will move the orb. Then I check the lights.', 'partial'), 'Then I check the lights.');
  assert.equal(summarizeThought('Moving the orb', 'partial'), 'Moving the orb');
  const clauseText = 'I will first look at the whole scene carefully, then nudge the orb';
  assert.equal(summarizeThought(clauseText, 'partial'), 'then nudge the orb', 'a long sentence falls back to its last clause');
  const tooLong = summarizeThought('Rebuilding every material of the large marble hall from scratch', 'partial');
  assert.ok(tooLong.length <= PARTIAL_CHARACTERS, `${tooLong.length} characters`);
  assert.ok(tooLong.startsWith('…'), 'the newest words stay and the start is cut');
  assert.ok(tooLong.endsWith('from scratch'));
  assert.equal(summarizeThought('then', 'partial'), 'then');
  assert.equal(summarizeThought('', 'partial'), '');
  assert.equal(summarizeThought('Anything at all', 'off'), '');
});

test('verbose keeps up to 160 characters of the running thought, the newest words last', () => {
  const words = Array.from({ length: 60 }, (unused, index) => `word${index}`).join(' ');
  const shown = summarizeThought(words, 'verbose');
  assert.ok(shown.length <= VERBOSE_CHARACTERS);
  assert.ok(shown.startsWith('…'));
  assert.ok(shown.endsWith('word59'));
  assert.equal(summarizeThought('Short one. Two sentences.', 'verbose'), 'Short one. Two sentences.');
});

test('model text only ever becomes text content, never markup', () => {
  const { thoughtBody, line } = makeThoughtBody({ mode: 'verbose' });
  const hostile = '<img src=x onerror=alert(1)> <script>boom()</script>';
  assert.equal(thoughtBody.setThought({ text: hostile, state: 'thinking' }), true);
  assert.equal(line.textContent, hostile, 'the characters are kept, shown as plain text');
  assert.equal(line.children.length, 0);
  assert.equal(thoughtBody.element.children.length, 4, 'the cloud gains no element from the text: the body and the three puffs');
});

test('the thought body shows a thinking mark with no text, then the line, and fades after four seconds without new text', () => withFakeClock(() => {
  const { thoughtBody, state, line, mark } = makeThoughtBody();
  assert.equal(thoughtBody.element.hidden, true);
  thoughtBody.setThought({ text: '', state: 'thinking' });
  assert.equal(thoughtBody.element.hidden, false);
  assert.equal(thoughtBody.element.dataset.empty, 'true');
  assert.equal(mark.hidden, false, 'the animated mark stands in for words');
  advance(THOUGHT_UPDATE_MILLISECONDS);
  thoughtBody.setThought({ text: 'Looking at the lights', state: 'working' });
  assert.equal(line.textContent, 'Looking at the lights');
  assert.equal(thoughtBody.element.dataset.empty, 'false');
  assert.equal(mark.hidden, true);
  advance(THOUGHT_LINGER_MILLISECONDS - 1);
  assert.equal(thoughtBody.element.dataset.shown, 'true', 'still showing just before the linger ends');
  thoughtBody.setThought({ text: 'Looking at the lights and the floor', state: 'working' });
  advance(THOUGHT_LINGER_MILLISECONDS - 1);
  assert.equal(thoughtBody.element.dataset.shown, 'true', 'new text starts the wait again');
  advance(1);
  assert.equal(thoughtBody.element.dataset.shown, 'false', 'it fades');
  assert.equal(state.dismissed, 1);
  assert.equal(thoughtBody.element.hidden, false, 'and leaves the page once the fade has played');
  advance(200);
  assert.equal(thoughtBody.element.hidden, true);
  assert.equal(thoughtBody.live, false);
}));

test('a stream of deltas redraws the line at most every 120 ms and ends on the newest text', () => withFakeClock(() => {
  const { thoughtBody, line } = makeThoughtBody();
  thoughtBody.setThought({ text: 'one', state: 'thinking' });
  thoughtBody.setThought({ text: 'one two', state: 'thinking' });
  thoughtBody.setThought({ text: 'one two three', state: 'thinking' });
  assert.equal(line.textContent, 'one', 'the deltas that follow within the window wait');
  advance(THOUGHT_UPDATE_MILLISECONDS);
  assert.equal(line.textContent, 'one two three');
}));

test('under reduced motion the line swaps at once and the thoughtBody leaves without a fade', () => withFakeClock(() => {
  const { thoughtBody, line } = makeThoughtBody({ reducedMotion: true });
  thoughtBody.setThought({ text: 'one', state: 'thinking' });
  thoughtBody.setThought({ text: 'one two', state: 'thinking' });
  assert.equal(line.textContent, 'one two', 'no smoothing delay');
  advance(THOUGHT_LINGER_MILLISECONDS);
  assert.equal(thoughtBody.element.hidden, true, 'hidden with no fade step');
}));

test('state idle, state done with no text and the off mode show no thoughtBody', () => withFakeClock(() => {
  const { thoughtBody, state } = makeThoughtBody();
  thoughtBody.setThought({ text: 'Working', state: 'working' });
  assert.equal(thoughtBody.setThought({ text: 'Working', state: 'idle' }), false);
  advance(200);
  assert.equal(thoughtBody.element.hidden, true);
  assert.equal(thoughtBody.setThought({ text: '', state: 'done' }), false);
  state.mode = 'off';
  assert.equal(thoughtBody.setThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(thoughtBody.element.hidden, true);
  state.mode = 'partial';
  assert.throws(() => thoughtBody.setThought({ text: 'x', state: 'dreaming' }), /thought state must be one of thinking, working, done, idle/);
}));

test('the label goes to the side of the tip that fits: left near the right edge, above near the bottom, and never past the viewport', () => {
  const partial = { ...LABEL_SIZES.partial };
  assert.deepEqual(chooseLabelPlacement([300, 300], 800, 600, partial), { horizontal: 'right', vertical: 'below', maximumWidth: partial.width });
  assert.equal(chooseLabelPlacement([760, 300], 800, 600, partial).horizontal, 'left');
  assert.equal(chooseLabelPlacement([300, 570], 800, 600, partial).vertical, 'above');
  const narrow = chooseLabelPlacement([100, 300], 160, 600, partial);
  assert.ok(narrow.maximumWidth < partial.width, 'a name that cannot fit anywhere is cut instead of leaving the viewport');
  for (const x of [0, 40, 400, 700, 790]) {
    for (const size of [LABEL_SIZES.partial, LABEL_SIZES.verbose]) {
      const { horizontal, maximumWidth } = chooseLabelPlacement([x, 300], 800, 600, size);
      const edge = horizontal === 'right' ? x + LABEL_OFFSET_PIXELS.right + maximumWidth : x - LABEL_OFFSET_PIXELS.left - maximumWidth;
      assert.ok(edge <= 800 && edge >= 0, `x ${x}: the label stays inside`);
    }
  }
});

test('the label keeps off the object it points at and clear of the toast band when it can', () => {
  const size = { ...LABEL_SIZES.partial };
  const object = { left: 330, top: 320, right: 560, bottom: 420 };
  const placement = chooseLabelPlacement([300, 300], 800, 600, { ...size, avoid: object });
  assert.deepEqual([placement.horizontal, placement.vertical], ['left', 'below'], 'below on the right would cover the object, so the first side that does not is taken');
  const nearTop = chooseLabelPlacement([300, 30], 800, 600, size);
  assert.equal(nearTop.vertical, 'below', 'above would leave the viewport');
  const clearOfToasts = chooseLabelPlacement([300, 40], 800, 600, { ...size, avoid: null });
  assert.equal(clearOfToasts.vertical, 'below');
  assert.equal(chooseLabelPlacement([300, 300], 800, 600, { ...size, avoid: { left: 0, top: 0, right: 100, bottom: 100 } }).horizontal, 'right', 'an object elsewhere changes nothing');
});

test('the label size is fixed per mode and the name-only size follows the name', () => {
  assert.deepEqual(labelSizeFor({ mode: 'partial', nameLength: 6, hasMark: true }), LABEL_SIZES.partial);
  assert.deepEqual(labelSizeFor({ mode: 'verbose', nameLength: 6, hasMark: false }), LABEL_SIZES.verbose);
  const plain = labelSizeFor({ mode: null, nameLength: 6, hasMark: false });
  const withMark = labelSizeFor({ mode: null, nameLength: 6, hasMark: true });
  assert.ok(withMark.width > plain.width, 'the mascot takes room');
  assert.ok(plain.height < LABEL_SIZES.partial.height);
  assert.ok(labelSizeFor({ mode: null, nameLength: 40, hasMark: true }).width <= 280, 'a long name is cut');
  assert.equal(LABEL_SIZES.verbose.height - LABEL_SIZES.partial.height, 2 * 17 + 4, 'verbose adds two lines of 17 px and 4 px for its larger lobes');
  assert.equal(LABEL_SIZES.partial.height, 25 + 28 + 17 + 18, 'the name label, the gap for the three puffs and one line of cloud');
});

test('the cloud shows only with a thought or a thinking state, and its puffs and lobes come from the same fill with no border or shadow', () => withFakeClock(() => {
  const { presence, thoughtElement, line, mark } = makePresence();
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  assert.equal(thoughtElement.hidden, true, 'nothing to say, no cloud');
  presence.setThought({ text: '', state: 'thinking' });
  advance(20);
  assert.equal(thoughtElement.hidden, false, 'thinking with no words shows the cloud of three dots');
  assert.equal(mark.hidden, false);
  assert.equal(mark.children.length, 3);
  assert.equal(thoughtElement.dataset.empty, 'true');
  presence.setThought({ text: 'Checking the lights', state: 'working' });
  advance(200);
  assert.equal(line.textContent, 'Checking the lights');
  assert.equal(mark.hidden, true);
  presence.setThought({ text: '', state: 'idle' });
  advance(200);
  assert.equal(presence.thoughtVisible, false, 'idle takes the cloud away');
  presence.setThought({ text: '', state: 'done' });
  advance(200);
  assert.equal(thoughtElement.hidden, true, 'done with no words shows no cloud');
  const css = registeredStudioStyles();
  const start = css.indexOf('.crucible-studio-agent-cloud {');
  const rule = css.slice(start, css.indexOf('}', start));
  assert.match(css.slice(css.indexOf('.crucible-studio-agent-thought {'), start), /color: var\(--studio-text\)/, 'the label text colour');
  assert.doesNotMatch(rule, /box-shadow|border:|filter|#[0-9a-f]{3}/i, 'no border, no shadow, no literal colour');
  assert.match(css, /\.crucible-studio-agent-cloud-fill \{ fill: var\(--studio-panel\); \}/, 'the lobes and the puffs come from the panel colour');
  assert.match(css, /\.crucible-studio-agent-cloud-ring \{ fill: color-mix\(in srgb, var\(--studio-text\) 26%, var\(--studio-panel\)\); \}/, 'a thin ring in the text colour at low alpha');
  assert.match(css, /\.crucible-studio-agent-puff-small \{ inline-size: 5px; block-size: 5px; \}/);
  assert.match(css, /\.crucible-studio-agent-puff-medium \{ inline-size: 8px; block-size: 8px; \}/);
  assert.match(css, /\.crucible-studio-agent-puff-large \{ inline-size: 11px; block-size: 11px; \}/);
  assert.match(css, /\.crucible-studio-agent-thinking > span \{ inline-size: 5px; block-size: 5px;[^}]*opacity: 0\.7;/, 'the dots are 5 px at 70 percent');
  presence.dispose();
}));

test('the puffs flip with the placement: they follow the side of the tip and sit toward the name label', () => {
  const css = registeredStudioStyles();
  for (const [side, edge] of [['right', 'start'], ['left', 'end']]) {
    assert.match(css, new RegExp(`data-label-side="${side}"\\] \\.crucible-studio-agent-puff-small \\{ inset-inline-${edge}: 9px;`));
  }
  assert.match(css, /data-label-vertical="below"\] \.crucible-studio-agent-puff-small \{ inset-block-start: -26px;/);
  assert.match(css, /data-label-vertical="above"\] \.crucible-studio-agent-puff-small \{ inset-block-end: -26px;/);
  const { presence, pointer, controller } = makePresence({ viewportWidth: 800, viewportHeight: 600, positions: { hero: [740, 560, 10, 10] } });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  assert.equal(pointer.dataset.labelSide, 'left', 'the group flips as one');
  assert.equal(pointer.dataset.labelVertical, 'above');
  assert.ok(controller.viewportWidth > 0);
  presence.dispose();
});

test('motion: reduced motion adds no looping class, state classes follow the mascot state, and the cloud drifts only while thinking', () => withFakeClock(() => {
  const { presence, markSlot, thoughtElement } = makePresence();
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  assert.equal(markSlot.className, 'crucible-studio-agent-mark is-idle');
  for (const state of ['thinking', 'working', 'done']) {
    presence.setThought({ text: 'Hmm', state });
    advance(200);
    assert.equal(markSlot.className, `crucible-studio-agent-mark is-${state}`);
  }
  presence.setThought({ text: 'Hmm', state: 'thinking' });
  advance(200);
  assert.match(thoughtElement.className, /is-drifting/);
  presence.setThought({ text: 'Hmm', state: 'working' });
  advance(200);
  assert.doesNotMatch(thoughtElement.className, /is-drifting/);
  presence.dispose();
  const reduced = makePresence({ reducedMotion: true });
  reduced.presence.show({ name: 'Claude', nodeIds: ['hero'] });
  reduced.presence.setThought({ text: 'Hmm', state: 'thinking' });
  advance(200);
  assert.equal(reduced.markSlot.className, 'crucible-studio-agent-mark', 'no state class, so no loop');
  assert.doesNotMatch(reduced.thoughtElement.className, /is-drifting/);
  const css = registeredStudioStyles();
  const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  .crucible-studio-agent-label'));
  assert.doesNotMatch(reducedBlock.slice(0, reducedBlock.indexOf('\n}\n')), /infinite/, 'nothing loops under reduced motion');
  reduced.presence.dispose();
}));

test('hovering the label or the cloud hops the mascot once and never takes pointer events from the viewport', () => withFakeClock(() => {
  const { presence, pointer, label, thoughtElement, markSlot } = makePresence();
  const listeners = [];
  pointer.parentElement = { addEventListener: (type, handler, options) => listeners.push({ type, handler, options }), removeEventListener() {} };
  label.getBoundingClientRect = () => ({ left: 10, top: 10, right: 60, bottom: 35 });
  thoughtElement.getBoundingClientRect = () => ({ left: 10, top: 50, right: 100, bottom: 80 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].type, 'pointermove');
  assert.equal(listeners[0].options.passive, true, 'a passive listener on the viewport, so a drag is never held up');
  const swallowed = [];
  const event = (clientX, clientY) => ({ clientX, clientY, preventDefault: () => swallowed.push('preventDefault'), stopPropagation: () => swallowed.push('stopPropagation') });
  const hops = () => markSlot.glides.length;
  const before = hops();
  listeners[0].handler(event(500, 500));
  assert.equal(hops(), before, 'away from the cursor nothing hops');
  listeners[0].handler(event(20, 20));
  listeners[0].handler(event(25, 22));
  assert.equal(hops(), before + 1, 'one hop for one visit');
  listeners[0].handler(event(500, 500));
  listeners[0].handler(event(20, 60));
  assert.equal(hops(), before + 2, 'the cloud hops it too');
  assert.deepEqual(swallowed, [], 'the handler never stops or cancels the event');
  const css = registeredStudioStyles();
  assert.match(css, /\.crucible-studio-agent-label \{[^}]*pointer-events: none/);
  assert.match(css, /\.crucible-studio-agent-thought \{[^}]*pointer-events: none/);
  presence.dispose();
}));

test('the cursor is the pointer, a name label and a thought cloud: the mascot and the name in a row, the cloud beside it, nothing else', () => withFakeClock(() => {
  const { presence, pointer, icon, label, markSlot, nameTag, thoughtElement, line } = makePresence();
  assert.deepEqual(pointer.children, [icon, label, thoughtElement], 'the pointer arrow, the name label and the cloud');
  assert.deepEqual(label.children[0].children, [markSlot, nameTag]);
  assert.equal(label.children.length, 1, 'the name label holds no thought text');
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  assert.equal(nameTag.textContent, 'Claude');
  assert.equal(markSlot.hidden, false, 'no kind, so the default mascot');
  assert.equal(markSlot.children[0].tagName, 'svg');
  assert.equal(thoughtElement.hidden, true, 'no thought, so there is no cloud, only the name');
  presence.setAgentKind('crucible');
  assert.equal(markSlot.hidden, false);
  assert.equal(markSlot.children.length, 1);
  assert.equal(pointer.children[0], icon, 'the mascot never replaces the pointer');
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  assert.equal(line.textContent, 'Moving the hero');
  assert.equal(thoughtElement.hidden, false);
  assert.equal(thoughtElement.dataset.mode, 'partial');
  presence.setThoughtMode('off');
  assert.equal(thoughtElement.hidden, true, 'off mode shows no cloud');
  assert.equal(nameTag.textContent, 'Claude');
  presence.dispose();
}));

test('the label placement is written on the cursor from the tip and the viewport size', () => {
  const { presence, pointer, controller } = makePresence({ viewportWidth: 800 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Hello there', state: 'thinking' });
  presence.place();
  assert.equal(pointer.dataset.labelSide, 'right');
  assert.equal(pointer.dataset.labelVertical, 'below');
  controller.viewportWidth = 150;
  presence.place();
  assert.equal(pointer.dataset.labelSide, 'left', 'a narrower viewport moves the whole label to the other side of the tip');
  presence.dispose();
});

test('a thought with no edit, selection or content flies the cursor in to the corner and out when the thought fades', () => withFakeClock(() => {
  const { presence, pointer, thoughtElement, line, nameTag } = makePresence({ positions: {} });
  assert.equal(presence.setThought({ text: 'Planning the scene', state: 'thinking', name: 'Claude' }), true);
  assert.equal(pointer.hidden, false);
  assert.equal(pointer.glides.length, 1, 'it flies in');
  assert.equal(pointer.style['--studio-agent-x'], '650px');
  assert.equal(pointer.style['--studio-agent-y'], '480px');
  assert.equal(line.textContent, 'Planning the scene');
  assert.equal(nameTag.textContent, 'Claude');
  assert.equal(thoughtElement.hidden, false);
  advance(THOUGHT_LINGER_MILLISECONDS + 200);
  assert.equal(thoughtElement.hidden, true);
  assert.equal(pointer.glides.length, 2, 'it flies out once the thought is gone');
  advance(2000);
  assert.equal(pointer.hidden, true);
  presence.dispose();
}));

test('before any edit the cursor perches beside the selected object, else beside the scene content, else in the corner', () => withFakeClock(() => {
  const positions = { chair: [300, 250, 100, 100], lamp: [500, 100, 60, 60] };
  const selected = makePresence({ positions, selectedNodeIds: ['chair'] });
  selected.presence.setThought({ text: 'Looking', state: 'thinking' });
  assert.equal(selected.pointer.style['--studio-agent-x'], '416px', 'right of the selected object, 16 px clear of its bounds');
  assert.equal(selected.pointer.style['--studio-agent-y'], '266px', 'near the top of its bounds, not at its centre');
  selected.presence.dispose();
  const content = makePresence({ positions });
  content.presence.setThought({ text: 'Looking', state: 'thinking' });
  assert.equal(content.pointer.style['--studio-agent-x'], '576px', 'right of the bounds of everything in the scene');
  assert.equal(content.pointer.style['--studio-agent-y'], '116px');
  content.presence.dispose();
  const offscreen = makePresence({ positions: { far: [2000, 2000, 50, 50] }, selectedNodeIds: ['far'] });
  offscreen.presence.setThought({ text: 'Looking', state: 'thinking' });
  assert.equal(offscreen.pointer.style['--studio-agent-x'], '650px', 'an object that is not on screen leaves the corner');
  offscreen.presence.dispose();
}));

test('a perch near the right edge goes to the left of the object', () => withFakeClock(() => {
  const { presence, pointer } = makePresence({ positions: { wide: [100, 250, 640, 100] }, selectedNodeIds: ['wide'] });
  presence.setThought({ text: 'Looking', state: 'thinking' });
  assert.equal(pointer.style['--studio-agent-x'], '84px');
  presence.dispose();
}));

test('after an edit in this run the cursor stays at the last edited object while the thought shows, and leaves when it fades', () => withFakeClock(() => {
  const { presence, pointer, thoughtElement } = makePresence({ positions: { hero: [100, 200, 10, 10], chair: [300, 250, 100, 100] }, selectedNodeIds: ['chair'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  assert.equal(presence.activeNodeId, 'hero');
  assert.equal(thoughtElement.hidden, false, 'the thought rides along with the cursor');
  const glidesBeforeWalkEnds = pointer.glides.length;
  advance(1700);
  assert.equal(pointer.hidden, false);
  assert.equal(presence.activeNodeId, 'hero', 'it stays at the last edited object instead of flying out or to the selection');
  assert.equal(pointer.glides.length, glidesBeforeWalkEnds, 'and does not fly anywhere');
  assert.equal(presence.place(), null, 'a resting cursor no longer outlines the object');
  advance(THOUGHT_LINGER_MILLISECONDS + 200);
  assert.equal(thoughtElement.hidden, true);
  assert.equal(pointer.glides.length, glidesBeforeWalkEnds + 1, 'when the thought fades it flies out');
  advance(2000);
  assert.equal(pointer.hidden, true);
  presence.hide();
  presence.dispose();
}));

test('a walk with no thought still flies out at its end, and an empty walk keeps a resting cursor on screen', () => withFakeClock(() => {
  const { presence, pointer } = makePresence();
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  advance(1700);
  assert.equal(pointer.glides.length, 2, 'in, then out');
  advance(2000);
  assert.equal(pointer.hidden, true);
  presence.setThought({ text: 'Thinking', state: 'thinking' });
  assert.equal(pointer.hidden, false);
  assert.equal(presence.show({ name: 'Claude', nodeIds: ['missing'] }), 0);
  assert.equal(pointer.hidden, false, 'an edit that has nothing to point at does not send a resting cursor away');
  presence.dispose();
}));

test('setThought takes an optional nodeId that must be a scene node id, and the cursor flies there', () => withFakeClock(() => {
  const positions = { hero: [100, 200, 10, 10], moon: [400, 100, 30, 30] };
  const { presence, pointer } = makePresence({ positions });
  for (const bad of ['ghost', '', 7, null, {}, ['hero']]) {
    presence.setThought({ text: 'Thinking', state: 'thinking', nodeId: bad });
    assert.equal(presence.activeNodeId, null, `${JSON.stringify(bad)} is ignored`);
  }
  assert.equal(pointer.hidden, false, 'the thought still shows at its perch');
  presence.setThought({ text: 'Looking at the moon', state: 'working', nodeId: 'moon' });
  assert.equal(presence.activeNodeId, 'moon');
  assert.equal(pointer.style['--studio-agent-x'], '415px', 'the cursor is at the centre of the named object');
  presence.setThought({ text: 'Now the hero', state: 'working', nodeId: 'hero' });
  assert.equal(presence.activeNodeId, 'moon', 'a second flight inside 600 ms waits');
  advance(FLIGHT_INTERVAL_MILLISECONDS);
  assert.equal(presence.activeNodeId, 'hero');
  presence.dispose();
}));

test('flights are at most one per 600 ms and a later target replaces a queued one', () => withFakeClock(() => {
  const positions = { first: [100, 100, 10, 10], second: [200, 100, 10, 10], third: [300, 100, 10, 10], fourth: [400, 100, 10, 10] };
  const { presence } = makePresence({ positions });
  presence.setThought({ text: 'a', state: 'working', nodeId: 'first' });
  assert.equal(presence.activeNodeId, 'first');
  advance(100);
  presence.setThought({ text: 'ab', state: 'working', nodeId: 'second' });
  advance(100);
  presence.setThought({ text: 'abc', state: 'working', nodeId: 'third' });
  assert.equal(presence.activeNodeId, 'first', 'nothing flies before the interval has passed');
  advance(FLIGHT_INTERVAL_MILLISECONDS - 200 - 10);
  assert.equal(presence.activeNodeId, 'first', 'still waiting just before the interval ends');
  advance(10);
  assert.equal(presence.activeNodeId, 'third', 'the later target replaced the queued one, so second was never visited');
  advance(FLIGHT_INTERVAL_MILLISECONDS + 1);
  presence.setThought({ text: 'abcd', state: 'working', nodeId: 'fourth' });
  assert.equal(presence.activeNodeId, 'fourth', 'after the interval a flight starts at once');
  presence.dispose();
}));

test('under reduced motion the cursor does not fly: it appears at the named object at once with no glide', () => withFakeClock(() => {
  const positions = { first: [100, 100, 10, 10], second: [300, 100, 10, 10] };
  const { presence, pointer } = makePresence({ positions, reducedMotion: true });
  presence.setThought({ text: 'a', state: 'working', nodeId: 'first' });
  presence.setThought({ text: 'ab', state: 'working', nodeId: 'second' });
  assert.equal(presence.activeNodeId, 'second', 'no waiting between targets');
  assert.equal(pointer.glides.length, 0, 'nothing is animated');
  presence.dispose();
}));

test('the off mode and a hidden cursor never show a thought', () => withFakeClock(() => {
  const { presence, thoughtElement } = makePresence();
  presence.setThoughtMode('off');
  assert.equal(presence.setThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(presence.element.hidden, true, 'the cursor does not fly in for a thought that is off');
  presence.setThoughtMode('partial');
  let cursorVisible = false;
  const handle = createAgentCursorHandle({ presence, isCursorVisible: () => cursorVisible });
  assert.equal(handle.setAgentThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(thoughtElement.hidden, true);
  cursorVisible = true;
  assert.equal(handle.setAgentThought({ text: 'Hello', state: 'thinking' }), true);
  presence.setThoughtMode('off');
  assert.equal(presence.thoughtVisible, false, 'switching the setting off takes the thought away at once');
  assert.equal(presence.element.glides.length, 2, 'and a cursor that only waited for it flies out');
  assert.throws(() => presence.setThoughtMode('loud'), /mode must be one of partial, verbose, off/);
  assert.throws(() => presence.setThought({ text: 7 }), /thought text must be a string/);
  presence.dispose();
}));

test('the cursor idle after a loop of thoughts leaves no timers and the styles run no script loop', () => withFakeClock(() => {
  const { presence } = makePresence();
  presence.setThought({ text: 'A', state: 'thinking' });
  advance(10000);
  assert.equal(presence.thoughtVisible, false);
  assert.equal(presence.element.hidden, true);
  mock.timers.runAll();
  assert.equal(presence.element.hidden, true, 'nothing wakes it again');
  const css = registeredStudioStyles();
  const pulseStart = css.indexOf('animation: crucible-studio-agent-thinking-breathe');
  const gateStart = css.indexOf('@media (prefers-reduced-motion: no-preference)', css.indexOf('crucible-studio-agent-thought {'));
  assert.ok(gateStart >= 0 && pulseStart > gateStart, 'the thinking pulse runs only where motion is allowed');
  assert.match(css.slice(pulseStart - 220, pulseStart), /not\(\[data-motion="reduced"\]\)[^{]*\[data-shown="true"\]/, 'and only while a thought is shown');
  assert.doesNotMatch(css, /pointer-events:\s*auto/);
  presence.dispose();
}));

test('the label is one flat surface on one radius token with the normal foreground, and its size change is eased with the motion token', () => {
  const css = registeredStudioStyles();
  const start = css.indexOf('.crucible-studio-agent-label {');
  const rule = css.slice(start, css.indexOf('}', start));
  assert.match(rule, /border-radius: var\(--studio-radius-control\)/);
  assert.match(rule, /background: var\(--studio-panel\)/);
  assert.match(rule, /color: var\(--studio-text\)/);
  assert.match(rule, /transition: inline-size var\(--studio-motion-base\) var\(--studio-ease-out\)/);
  assert.doesNotMatch(rule, /box-shadow|border:|filter|outline|#[0-9a-f]{3}/i, 'no shadow, no second border, no literal colour');
  assert.doesNotMatch(css, /crucible-studio-agent-label::(before|after)/, 'no tail');
  assert.match(css, /prefers-reduced-motion: reduce\)[^}]*\{\s*\.crucible-studio-agent-label \{ transition: none; \}/, 'reduced motion swaps the size at once');
});

test('an agent kind without art wears the default mascot, one with art shows it in the label, and frames follow the thought state', () => withFakeClock(() => {
  const { presence, markSlot, icon, pointer } = makePresence();
  assert.equal(presence.setAgentKind('some-new-agent'), false, 'unknown ids are fine and have no art of their own');
  assert.equal(markSlot.hidden, false);
  assert.equal(markSlot.children.length, 1);
  assert.equal(markSlot.children[0].tagName, 'svg', 'the code-drawn default');
  registerAgentMascot('test-agent', {
    art: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>' },
    frames: { thinking: { url: './assets/test-agent-thinking.svg' } },
  });
  try {
    assert.equal(presence.setAgentKind('test-agent'), true);
    const [idleArt] = markSlot.children;
    assert.equal(idleArt.tagName, 'img');
    assert.match(idleArt.attributes.src, /^data:image\/svg\+xml;charset=utf-8,/);
    assert.equal(idleArt.attributes.alt, '');
    assert.equal(markSlot.hidden, false);
    presence.setThought({ text: 'Hmm', state: 'thinking' });
    assert.equal(markSlot.children[0].attributes.src, './assets/test-agent-thinking.svg', 'the thinking frame');
    presence.setThought({ text: 'Hmm', state: 'working' });
    assert.match(markSlot.children[0].attributes.src, /^data:image\/svg\+xml/, 'a state without a frame falls back to the base art');
    presence.setAgentKind(null);
    assert.equal(markSlot.hidden, false, 'no kind gives the default mascot');
    assert.equal(markSlot.children[0].tagName, 'svg');
    assert.equal(pointer.children[0], icon, 'and the pointer was never replaced');
  } finally {
    unregisterAgentMascot('test-agent');
  }
  presence.dispose();
}));

test('the Crucible pot is the one built-in mascot and is built from the brand mark, not drawn again', () => {
  const { presence, markSlot } = makePresence();
  assert.equal(presence.setAgentKind('crucible'), true);
  const [pot] = markSlot.children;
  assert.equal(pot.tagName, 'svg');
  assert.equal(pot.children.length, 7, 'one path per layer of the brand mark');
  assert.match(pot.children[0].attributes.class, /^crucible-studio-mark-/);
  for (const kind of ['claude-code', 'codex', 'opencode', 'gemini', 'cursor']) {
    assert.equal(hasOwnAgentMascot(kind), false, `${kind} ships no third-party art`);
    assert.equal(resolveAgentMascot(kind), resolveAgentMascot('default'), `${kind} wears the default mascot`);
  }
  assert.equal(hasOwnAgentMascot('crucible'), true);
  assert.equal(hasOwnAgentMascot('default'), false, 'the default is not own art');
  presence.dispose();
});

test('the default mascot is code-drawn in currentColor with no literal colour or outside reference, and a host can replace and restore it', () => {
  const documentReference = {
    createElementNS: (namespace, tag) => ({ tag, namespace, attributes: {}, children: [], setAttribute(name, value) { this.attributes[name] = value; }, append(...nodes) { this.children.push(...nodes); } }),
  };
  for (const state of ['idle', 'thinking', 'working', 'done']) {
    const picture = resolveAgentMascot('default', state).build(documentReference);
    const serialized = JSON.stringify([picture.attributes, picture.children.map(path => path.attributes)]);
    assert.doesNotMatch(serialized, /#[0-9a-f]{3,8}|rgb|hsl|url\(|href|https?:/i, `${state} frame has no literal colour or outside reference`);
    assert.equal(picture.children.every(path => path.attributes.fill === 'currentColor' && path.attributes['fill-rule'] === 'evenodd'), true);
  }
  assert.notEqual(resolveAgentMascot('default', 'thinking'), resolveAgentMascot('default', 'idle'), 'a thinking frame exists');
  const builtIn = resolveAgentMascot('default');
  registerAgentMascot('default', { art: { url: './assets/my-default.svg' } });
  try {
    assert.equal(resolveAgentMascot('default').url, './assets/my-default.svg');
    assert.equal(resolveAgentMascot('unseen-agent').url, './assets/my-default.svg', 'an agent without art wears the replacement');
    assert.equal(hasOwnAgentMascot('default'), false);
  } finally {
    unregisterAgentMascot('default');
  }
  assert.equal(resolveAgentMascot('default'), builtIn, 'unregistering the default restores the built-in one');
  assert.equal(resolveAgentMascot('unseen-agent'), builtIn);
});

test('the mascot registry refuses bad kinds, remote images and ambiguous art, and says what to pass', () => {
  assert.throws(() => assertAgentKind('Claude Code'), /short lowercase id such as "claude-code"/);
  assert.throws(() => assertAgentKind(''), /short lowercase id/);
  assert.throws(() => registerAgentMascot('x1', { art: { url: 'https://example.com/a.png' } }), /own assets or a data:image URL/);
  assert.throws(() => registerAgentMascot('x1', { art: { url: '//example.com/a.png' } }), /own assets/);
  assert.throws(() => registerAgentMascot('x1', { art: { url: 'javascript:alert(1)' } }), /own assets/);
  assert.throws(() => registerAgentMascot('x1', { art: { url: './a.png', svg: '<svg/>' } }), /exactly one of url, svg or build/);
  assert.throws(() => registerAgentMascot('x1', { art: { svg: '<div>' } }), /inline <svg> string/);
  assert.throws(() => registerAgentMascot('x1', { frames: { sleeping: { url: './a.png' } } }), /no state "sleeping"/);
  assert.throws(() => registerAgentMascot('x1', {}), /needs art or at least one frame/);
  assert.equal(hasOwnAgentMascot('x1'), false);
  assert.equal(resolveAgentMascot('x1'), resolveAgentMascot('default'));
});

test('the cloud shape is round lobes along every edge that overlap their neighbours and grow in number with the width', () => {
  const partial = CLOUD_LOBE_PIXELS.partial;
  const short = cloudShape(51, 35, partial);
  const long = cloudShape(233, 35, partial);
  assert.ok(long.lobes.length > short.lobes.length + 6, 'a longer cloud has more lobes');
  const topRow = long.lobes.filter(([, y]) => y === partial + 1).map(([x]) => x).sort((first, second) => first - second);
  for (let index = 1; index < topRow.length; index += 1) {
    const gap = topRow[index] - topRow[index - 1];
    assert.ok(gap < 2 * partial * 0.85, 'neighbouring lobes overlap by more than a seventh of their width, so no straight run is left');
    assert.ok(gap > partial, 'and are not stacked on each other');
  }
  assert.equal(topRow[0], partial + 1, 'the first lobe sits in the corner');
  assert.equal(topRow.at(-1), 233 - partial - 1, 'and the last in the other corner');
  const bottomCount = long.lobes.filter(([, y]) => y === 35 - partial - 1).length;
  assert.equal(bottomCount, topRow.length, 'the bottom edge is scalloped like the top');
  const verbose = cloudShape(264, 73, CLOUD_LOBE_PIXELS.verbose);
  const verboseRadius = CLOUD_LOBE_PIXELS.verbose;
  const leftColumn = verbose.lobes.filter(([x]) => x === verboseRadius + 1).map(([, y]) => y).sort((first, second) => first - second);
  for (let index = 1; index < leftColumn.length; index += 1) {
    assert.ok(leftColumn[index] - leftColumn[index - 1] < 2 * verboseRadius, 'the tall side has no straight run longer than one lobe');
  }
  assert.ok(CLOUD_LOBE_PIXELS.partial / 35 > 0.3 && CLOUD_LOBE_PIXELS.partial / 35 < 0.5, 'the lobe radius is about a third of the one line height');
  assert.deepEqual(cloudShape(10, 10, 12), { lobes: [], core: null }, 'a box too small for a lobe draws nothing');
});

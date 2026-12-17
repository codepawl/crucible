import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  chooseLabelPlacement,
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
  assert.ok(tooLong.endsWith('…'), 'the start of the sentence stays and the end is cut with an ellipsis');
  assert.ok(tooLong.startsWith('Rebuilding every material'));
  assert.equal(tooLong, 'Rebuilding every material of…', 'the cut falls between words, never inside one');
  assert.equal(
    summarizeThought('Adding a striped tower above the rock', 'partial'),
    'Adding a striped tower above…',
  );
  const oneLongWord = summarizeThought('Supercalifragilisticexpialidocious-and-more-of-it', 'partial');
  assert.equal(oneLongWord.length, PARTIAL_CHARACTERS, 'a single long word is still cut at the cap');
  assert.equal(summarizeThought('then', 'partial'), 'then');
  assert.equal(summarizeThought('', 'partial'), '');
  assert.equal(summarizeThought('Anything at all', 'off'), '');
});

test('verbose keeps up to 72 characters (two lines) of the running thought, the newest words last', () => {
  const words = Array.from({ length: 60 }, (unused, index) => `word${index}`).join(' ');
  const shown = summarizeThought(words, 'verbose');
  assert.ok(shown.length <= VERBOSE_CHARACTERS);
  assert.ok(shown.startsWith('word0 word1'), 'the start stays');
  assert.ok(shown.endsWith('…'));
  const crowded = 'Old stuff happened here and it was long enough to push past the limit. Now moving the hero to the left.';
  assert.equal(summarizeThought(crowded, 'verbose'), 'Now moving the hero to the left.', 'older sentences that do not fit drop from the front');
  assert.equal(summarizeThought('Short one. Two sentences.', 'verbose'), 'Short one. Two sentences.');
});

test('model text only ever becomes text content, never markup', () => {
  const { thoughtBody, line } = makeThoughtBody({ mode: 'verbose' });
  const hostile = '<img src=x onerror=alert(1)> <script>boom()</script>';
  assert.equal(thoughtBody.setThought({ text: hostile, state: 'thinking' }), true);
  assert.equal(line.textContent, hostile, 'the characters are kept, shown as plain text');
  assert.equal(line.children.length, 0);
  assert.equal(thoughtBody.element.children.length, 1, 'the thought gains no element from the text: it stays one box');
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
  assert.deepEqual(chooseLabelPlacement([300, 300], 800, 600, partial), { horizontal: 'right', vertical: 'below', maximumWidth: partial.width, availableWidth: 473 });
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
  assert.equal(LABEL_SIZES.verbose.height - LABEL_SIZES.partial.height, 14, 'verbose adds one more line of 14 px');
  assert.equal(LABEL_SIZES.partial.height, 20 + 3 + 14 + 6, 'the name label, a 3 px gap and one line in a box with 3 px padding');
  assert.deepEqual([LABEL_SIZES.partial.width, LABEL_SIZES.verbose.width], [180, 200]);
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
  presence.dispose();
}));

function ruleOf(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `${selector} has a rule`);
  return css.slice(start, css.indexOf('}', start));
}

test('the thought is one plain rounded box: control radius, translucent panel, a hairline ring, italic 11 px text, no blur, shadow, hex or svg', () => {
  const css = registeredStudioStyles();
  const box = ruleOf(css, '.crucible-studio-agent-thought-box');
  assert.match(box, /border-radius: var\(--studio-radius-control\)/);
  assert.match(box, /background: color-mix\(in srgb, var\(--studio-panel\) 86%, transparent\)/);
  assert.match(box, /outline: 1px solid color-mix\(in srgb, var\(--studio-text\)/);
  assert.match(box, /padding: 3px 7px/);
  assert.match(box, /font: italic 500 11px\/14px/);
  assert.match(box, /color: color-mix\(in srgb, var\(--studio-text\) 82%, transparent\)/, 'dimmed to read as a thought, above 4.5:1 in both themes');
  assert.match(ruleOf(css, '.crucible-studio-agent-thought-line'), /padding-inline-end: 2px/, 'room for the italic overhang, also before the ellipsis');
  assert.doesNotMatch(box, /box-shadow|blur|filter|#[0-9a-f]{3}/i);
  assert.doesNotMatch(css, /agent-puff|agent-cloud|cloud-shape|drift/, 'the cloud, the puffs and the drift are gone');
  assert.match(css, /\.crucible-studio-agent-thought\[data-mode="partial"\] \{ max-inline-size: min\(var\(--studio-agent-label-room, 180px\), 180px\); \}/);
  assert.match(css, /\.crucible-studio-agent-thought\[data-mode="verbose"\] \{ max-inline-size: min\(var\(--studio-agent-label-room, 200px\), 200px\); \}/);
  assert.match(css, /data-mode="partial"\] \.crucible-studio-agent-thought-line \{ white-space: nowrap; text-overflow: ellipsis; \}/, 'partial is one line with an ellipsis');
  assert.match(css, /data-mode="verbose"\] \.crucible-studio-agent-thought-line \{[^}]*-webkit-line-clamp: 2; line-clamp: 2;/, 'verbose clamps at two lines');
  assert.match(css, /\.crucible-studio-agent-thinking > span \{ inline-size: 4px; block-size: 4px;/, 'the dots are 4 px');
  assert.match(ruleOf(css, '.crucible-studio-agent-label'), /padding: 2px 6px;/);
});

test('the box sits right under the name label with a 3 px gap, and the group flips as one', () => {
  const css = registeredStudioStyles();
  assert.match(css, /data-label-vertical="below"\] \.crucible-studio-agent-thought \{ inset-block-start: calc\(15px \+ var\(--studio-agent-label-height\) \+ var\(--studio-agent-thought-gap\)\); \}/);
  assert.match(css, /--studio-agent-label-height: 20px; --studio-agent-thought-gap: 3px;/);
  assert.match(css, /data-label-side="left"\] \.crucible-studio-agent-thought \{ inset-inline-end:/, 'mirrored, aligned with the label edge');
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
  assert.equal(thoughtElement.className, 'crucible-studio-agent-thought', 'no drifting class: the box never loops');
  presence.dispose();
  const reduced = makePresence({ reducedMotion: true });
  reduced.presence.show({ name: 'Claude', nodeIds: ['hero'] });
  reduced.presence.setThought({ text: 'Hmm', state: 'thinking' });
  advance(200);
  assert.equal(reduced.markSlot.className, 'crucible-studio-agent-mark', 'no state class, so no loop');
  const css = registeredStudioStyles();
  assert.match(css, /data-shown="true"\] \{\s*animation: crucible-studio-agent-thought-in 140ms/, 'in over 140 ms with a 4 px rise');
  assert.match(css, /@keyframes crucible-studio-agent-thought-in \{\s*from \{ opacity: 0; transform: translateY\(4px\); \}/);
  assert.match(css, /data-shown="false"\] \{ opacity: 0; transform: translateY\(4px\); transition: opacity 100ms/, 'out over 100 ms');
  assert.match(css, /@keyframes crucible-studio-agent-dot \{\s*0%, 60%, 100% \{ transform: translateY\(0\); \}\s*30% \{ transform: translateY\(-2px\); \}/, 'the dots bounce on transform only');
  const reducedRule = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  .crucible-studio .crucible-studio-agent-dismiss'));
  assert.match(reducedRule, /data-shown="true"\] \{ animation: none; \}/, 'reduced motion appears and goes at once');
  const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  .crucible-studio .crucible-studio-agent-dismiss'));
  assert.doesNotMatch(reducedBlock.slice(0, reducedBlock.indexOf('\n}\n')), /infinite/, 'nothing loops under reduced motion');
  reduced.presence.dispose();
}));

test('hovering the label or the cloud hops the mascot once and never takes pointer events from the viewport', () => withFakeClock(() => {
  const { presence, pointer, label, thoughtElement, markSlot } = makePresence();
  const listeners = [];
  pointer.parentElement = { addEventListener: (type, handler, options) => listeners.push({ type, handler, options }), removeEventListener() {} };
  label.getBoundingClientRect = () => ({ left: 10, top: 10, right: 60, bottom: 30 });
  thoughtElement.getBoundingClientRect = () => ({ left: 10, top: 50, right: 100, bottom: 80 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  assert.deepEqual(listeners.map(listener => listener.type), ['pointermove', 'pointerdown']);
  assert.equal(listeners[0].options.passive, true, 'a passive listener on the viewport, so a drag is never held up');
  assert.equal(listeners[1].options.passive, true);
  assert.equal(listeners[1].options.capture, true);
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
  assert.match(css, /\.crucible-studio-agent-cursor \{[^}]*\}/);
  assert.doesNotMatch(css.slice(css.indexOf('.crucible-studio-agent-cursor {'), css.indexOf('.crucible-studio-agent-label {')), /pointer-events: auto/, 'the cursor group itself never takes events');
  presence.dispose();
}));

test('only the x takes the pointer, and only while the group is hovered or the x has focus; everything else lets drags and picks through', () => withFakeClock(() => {
  const css = registeredStudioStyles();
  const autoRules = css.split('\n').filter(line => /pointer-events: auto/.test(line));
  assert.equal(autoRules.length, 1, 'one rule gives pointer events back');
  assert.match(css, /data-hover="true"\] \.crucible-studio-agent-dismiss,\n\.crucible-studio-agent-dismiss:focus-visible \{ opacity: 1; pointer-events: auto; \}/);
  assert.match(ruleOf(css, '.crucible-studio-agent-dismiss'), /opacity: 0;\s*pointer-events: none;/, 'hidden and inert until hovered');

  assert.match(css, /\.crucible-studio-agent-dismiss:focus-visible \{ outline: 2px solid var\(--studio-accent\)/, 'a visible focus ring');
  assert.match(ruleOf(css, '.crucible-studio .crucible-studio-agent-dismiss'), /justify-content: center;\s*inline-size: 20px;\s*block-size: 20px;\s*min-inline-size: 0;\s*min-block-size: 0;/, 'a 20 px box with the glyph centred, beating the 32 px Studio button minimum');
  assert.match(css, /data-label-side="right"\] \.crucible-studio-agent-dismiss \{ inset-inline-start: calc\(100% \+ 2px\); \}/, 'a 2 px gap from the label');
  const { presence, pointer, label, dismissButton } = makeDismissable();
  const listeners = pointer.parentElement.listeners;
  label.getBoundingClientRect = () => ({ left: 100, top: 100, right: 160, bottom: 120 });
  dismissButton.getBoundingClientRect = () => ({ left: 160, top: 100, right: 180, bottom: 120 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  const move = (clientX, clientY) => listeners.find(listener => listener.type === 'pointermove').handler({ clientX, clientY });
  move(500, 500);
  assert.equal(pointer.dataset.hover, undefined);
  move(170, 110);
  assert.equal(pointer.dataset.hover, 'true', 'the x itself counts as the group, so it can be reached');
  move(110, 110);
  assert.equal(pointer.dataset.hover, 'true');
  move(500, 500);
  assert.equal(pointer.dataset.hover, undefined, 'the x goes when the pointer leaves');
  presence.dispose();
}));

function makeDismissable(options) {
  const made = makePresence(options);
  const listeners = [];
  made.pointer.parentElement = {
    listeners,
    addEventListener: (type, handler, listenerOptions) => listeners.push({ type, handler, options: listenerOptions }),
    removeEventListener: (type, handler) => {
      const index = listeners.findIndex(listener => listener.type === type && listener.handler === handler);
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    },
  };
  return { ...made, dismissButton: made.label.children[1] };
}

test('the x is a real button with a label, outside any aria-hidden parent, and it dismisses the cursor with an event for the host', () => withFakeClock(() => {
  const dismissals = [];
  const document = makeFakeDocument();
  const controller = { viewportWidth: 800, viewportHeight: 600, selectedNodeIds: [], scene: { exportRecipe: () => ({ nodes: [{ id: 'hero' }] }) }, nodeOutline: () => [[100, 200], [110, 200], [110, 210], [100, 210]] };
  const clickHandlers = [];
  const originalCreate = document.createElement;
  document.createElement = tagName => {
    const element = originalCreate(tagName);
    element.addEventListener = (type, handler) => clickHandlers.push({ element, type, handler });
    return element;
  };
  const presence = createAgentPresence(document, { controller, requestDraw() {}, onDismiss: () => dismissals.push('dismissed') });
  const [, label, thoughtElement] = presence.element.children;
  const [head, button] = label.children;
  assert.equal(button.tagName, 'button');
  assert.equal(button.attributes['aria-label'], 'Hide agent cursor');
  assert.equal(button.attributes.type, 'button');
  assert.equal(presence.element.attributes['aria-hidden'], undefined, 'the focusable x is not inside an aria-hidden parent');
  assert.equal(label.attributes['aria-hidden'], undefined);
  assert.equal(head.attributes['aria-hidden'], 'true', 'the decorative children are hidden one by one');
  assert.equal(thoughtElement.attributes['aria-hidden'], 'true');
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'thinking' });
  assert.equal(presence.element.hidden, false);
  clickHandlers.find(handler => handler.element === button && handler.type === 'click').handler();
  assert.deepEqual(dismissals, ['dismissed']);
  assert.equal(presence.element.hidden, true, 'pointer, label and thought go');
  assert.equal(presence.thoughtVisible, false);
  assert.equal(presence.dismissed, true);
  assert.equal(presence.show({ name: 'Claude', nodeIds: ['hero'] }), 0, 'an edit in the same run stays hidden');
  assert.equal(presence.setThought({ text: 'More', state: 'working' }), false, 'so does the rest of the run');
  assert.equal(presence.element.hidden, true);
  presence.setThought({ text: '', state: 'done' });
  presence.setThought({ text: 'Starting again', state: 'thinking' });
  assert.equal(presence.dismissed, false, 'the next run brings it back');
  assert.equal(presence.element.hidden, false);
  presence.dismiss();
  presence.dismiss();
  assert.equal(dismissals.length, 2, 'dismiss() works from code, once per run');
  presence.dispose();
}));

test('a press in the viewport hides the thought box at once, the label stays, and it returns after 2 s without pointer activity', () => withFakeClock(() => {
  const { presence, pointer, thoughtElement } = makeDismissable();
  const listeners = pointer.parentElement.listeners;
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  advance(20);
  const down = listeners.find(listener => listener.type === 'pointerdown');
  const move = listeners.find(listener => listener.type === 'pointermove');
  assert.equal(thoughtElement.dataset.suppressed, undefined);
  down.handler({ clientX: 400, clientY: 400 });
  assert.equal(thoughtElement.dataset.suppressed, 'true', 'hidden at once');
  assert.equal(pointer.hidden, false, 'the small label stays');
  assert.match(registeredStudioStyles(), /data-suppressed="true"\] \{ opacity: 0; transition: opacity 100ms/);
  advance(1500);
  move.handler({ clientX: 420, clientY: 420 });
  advance(1500);
  assert.equal(thoughtElement.dataset.suppressed, 'true', 'moving the pointer starts the 2 s again');
  advance(600);
  assert.equal(thoughtElement.dataset.suppressed, undefined, 'back after 2 s of calm');
  presence.setThought({ text: 'Next thought', state: 'working' });
  advance(200);
  assert.equal(presence.thoughtVisible, true);
  down.handler({ clientX: 1, clientY: 1 });
  presence.dispose();
  assert.equal(listeners.length, 0, 'both listeners are removed on dispose');
  advance(3000);
}));

test('the thought box is as wide and tall as the mode says, with an ellipsis for partial and a two line clamp for verbose', () => {
  assert.deepEqual(LABEL_SIZES.partial, { width: 180, height: 43 });
  assert.deepEqual(LABEL_SIZES.verbose, { width: 200, height: 57 });
  const { presence, pointer } = makePresence({ viewportWidth: 800, viewportHeight: 600 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'x'.repeat(100), state: 'working' });
  assert.equal(pointer.style['--studio-agent-label-room'], '180px', 'room for the box less the 20 px x');
  presence.setThoughtMode('verbose');
  assert.equal(pointer.style['--studio-agent-label-room'], '200px');
  presence.dispose();
});

test('the name label keeps its natural width in the dots state: its room does not shrink to the narrow box', () => withFakeClock(() => {
  const { presence, pointer } = makePresence({ viewportWidth: 800, viewportHeight: 600 });
  presence.show({ name: 'Codex', nodeIds: ['hero'] });
  presence.setThought({ text: '', state: 'thinking' });
  advance(200);
  assert.equal(pointer.style['--studio-agent-label-room'], '280px', 'the label may grow to its own maximum, not to a 63 px estimate of the name');
  presence.dispose();
}));

test('the agent cursor setting is reachable through the public preferences API and an off cursor ignores thoughts', () => {
  const calls = [];
  const handle = createAgentCursorHandle({ presence: { setThought: thought => { calls.push(thought); return true; }, setAgentKind: () => true }, isCursorVisible: () => false });
  assert.equal(handle.setAgentThought({ text: 'Hmm', state: 'thinking' }), false);
  assert.deepEqual(calls, [], 'off means no cursor during runs');
});

test('the cursor is the pointer, a name label with its x and a thought box: the mascot and the name in a row, the box under it, nothing else', () => withFakeClock(() => {
  const { presence, pointer, icon, label, markSlot, nameTag, thoughtElement, line } = makePresence();
  assert.deepEqual(pointer.children, [icon, label, thoughtElement], 'the pointer arrow, the name label and the box');
  assert.deepEqual(label.children[0].children, [markSlot, nameTag]);
  assert.equal(label.children.length, 2, 'the name label holds the row and the x, no thought text');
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
  const pulseStart = css.indexOf('animation: crucible-studio-agent-dot');
  const gateStart = css.indexOf('@media (prefers-reduced-motion: no-preference)', css.indexOf('crucible-studio-agent-thought {'));
  assert.ok(gateStart >= 0 && pulseStart > gateStart, 'the thinking pulse runs only where motion is allowed');
  assert.match(css.slice(pulseStart - 220, pulseStart), /not\(\[data-motion="reduced"\]\)[^{]*\[data-shown="true"\]/, 'and only while a thought is shown');
  presence.dispose();
}));

test('the label is one flat surface on one radius token with the normal foreground, and its size change is eased with the motion token', () => {
  const css = registeredStudioStyles();
  const start = css.indexOf('.crucible-studio-agent-label {');
  const rule = css.slice(start, css.indexOf('}', start));
  assert.match(rule, /border-radius: var\(--studio-radius-control\)/);
  assert.match(rule, /background: var\(--studio-panel\)/);
  assert.match(rule, /color: var\(--studio-text\)/);
  assert.doesNotMatch(rule, /transition/, 'the label size is not animated, width is a layout property (#3223)');
  assert.doesNotMatch(rule, /box-shadow|border:|filter|outline|#[0-9a-f]{3}/i, 'no shadow, no second border, no literal colour');
  assert.doesNotMatch(css, /crucible-studio-agent-label::(before|after)/, 'no tail');
  assert.match(css, /prefers-reduced-motion: reduce\)[^}]*\{\s*\.crucible-studio \.crucible-studio-agent-dismiss \{ transition: none; \}/, 'reduced motion switches the dismiss fade off');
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
  assert.equal(pot.children.length, 2, 'one path per layer of the brand mark');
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

test('identical text that arrives while the body fades out brings it back and starts the wait again (#4104)', () => withFakeClock(() => {
  const { thoughtBody } = makeThoughtBody();
  thoughtBody.setThought({ text: 'Checking the lights', state: 'working' });
  advance(THOUGHT_LINGER_MILLISECONDS);
  assert.equal(thoughtBody.element.dataset.shown, 'false', 'fading');
  thoughtBody.setThought({ text: 'Checking the lights', state: 'working' });
  advance(300);
  assert.equal(thoughtBody.element.hidden, false, 'the pending fade no longer hides a live thought');
  assert.equal(thoughtBody.element.dataset.shown, 'true');
  assert.equal(thoughtBody.live, true);
}));

test('a thought state that is not allowed throws even after the person dismissed the cursor (#4104)', () => withFakeClock(() => {
  const { presence } = makePresence();
  presence.setThought({ text: 'x', state: 'thinking' });
  presence.dismiss();
  assert.throws(() => presence.setThought({ text: 'x', state: 'dreaming' }), /thought state must be one of/);
  assert.equal(presence.dismissed, true);
  presence.dispose();
}));

test('asking again for the node the cursor is on drops the flight that was queued for another (#4104)', () => withFakeClock(() => {
  const { presence, pointer } = makePresence({ positions: { a: [100, 100, 10, 10], b: [300, 300, 10, 10] } });
  presence.setThought({ text: 'one', state: 'thinking', nodeId: 'a' });
  presence.setThought({ text: 'two', state: 'thinking', nodeId: 'b' });
  presence.setThought({ text: 'three', state: 'thinking', nodeId: 'a' });
  advance(FLIGHT_INTERVAL_MILLISECONDS + 50);
  assert.equal(pointer.dataset.nodeId, 'a', 'the newest target wins');
  presence.dispose();
}));

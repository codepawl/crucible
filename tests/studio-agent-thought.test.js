import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  chooseBubblePlacement,
  chooseNameTagPlacement,
  cleanThoughtText,
  createThoughtBubble,
  PARTIAL_CHARACTERS,
  summarizeThought,
  THOUGHT_LINGER_MILLISECONDS,
  THOUGHT_UPDATE_MILLISECONDS,
  VERBOSE_CHARACTERS,
} from '../src/studio-agent-thought.js';
import { assertAgentKind, registerAgentMascot, resolveAgentMascot, unregisterAgentMascot } from '../src/studio-agent-mascot.js';
import { createAgentCursorHandle, createAgentPresence } from '../src/studio-agent-presence.js';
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

function makeBubble({ mode = 'partial', reducedMotion = false } = {}) {
  const state = { mode, dismissed: 0 };
  const bubble = createThoughtBubble(makeFakeDocument(), {
    readMode: () => state.mode,
    isReducedMotion: () => reducedMotion,
    onDismissed: () => { state.dismissed += 1; },
  });
  return { bubble, state, line: bubble.element.children[0], mark: bubble.element.children[1] };
}

function makePresence({ viewportWidth = 800, viewportHeight = 600, positions = { hero: [100, 200] }, reducedMotion = false } = {}) {
  const document = makeFakeDocument({ reducedMotion });
  const controller = { viewportWidth, viewportHeight, nodeOutline: nodeId => (positions[nodeId] ? [[...positions[nodeId]], [positions[nodeId][0] + 10, positions[nodeId][1]], [positions[nodeId][0], positions[nodeId][1] + 10]] : null) };
  const presence = createAgentPresence(document, { controller, requestDraw() {}, isReducedMotion: () => reducedMotion });
  const [artSlot, , bubbleElement] = presence.element.children;
  return { presence, controller, artSlot, bubbleElement, line: bubbleElement.children[0], mark: bubbleElement.children[1] };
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
  const { bubble, line } = makeBubble({ mode: 'verbose' });
  const hostile = '<img src=x onerror=alert(1)> <script>boom()</script>';
  assert.equal(bubble.setThought({ text: hostile, state: 'thinking' }), true);
  assert.equal(line.textContent, hostile, 'the characters are kept, shown as plain text');
  assert.equal(line.children.length, 0);
  assert.equal(bubble.element.children.length, 2, 'the bubble gains no element from the text');
  assert.equal(bubble.element.attributes['aria-hidden'], 'true', 'screen readers get the chat log, not every delta');
});

test('the bubble shows a thinking mark with no text, then the line, and fades after four seconds without new text', () => withFakeClock(() => {
  const { bubble, state, line, mark } = makeBubble();
  assert.equal(bubble.element.hidden, true);
  bubble.setThought({ text: '', state: 'thinking' });
  assert.equal(bubble.element.hidden, false);
  assert.equal(bubble.element.dataset.empty, 'true');
  assert.equal(mark.hidden, false, 'the animated mark stands in for words');
  advance(THOUGHT_UPDATE_MILLISECONDS);
  bubble.setThought({ text: 'Looking at the lights', state: 'working' });
  assert.equal(line.textContent, 'Looking at the lights');
  assert.equal(bubble.element.dataset.empty, 'false');
  assert.equal(mark.hidden, true);
  advance(THOUGHT_LINGER_MILLISECONDS - 1);
  assert.equal(bubble.element.dataset.shown, 'true', 'still showing just before the linger ends');
  bubble.setThought({ text: 'Looking at the lights and the floor', state: 'working' });
  advance(THOUGHT_LINGER_MILLISECONDS - 1);
  assert.equal(bubble.element.dataset.shown, 'true', 'new text starts the wait again');
  advance(1);
  assert.equal(bubble.element.dataset.shown, 'false', 'it fades');
  assert.equal(state.dismissed, 1);
  assert.equal(bubble.element.hidden, false, 'and leaves the page once the fade has played');
  advance(200);
  assert.equal(bubble.element.hidden, true);
  assert.equal(bubble.live, false);
}));

test('a stream of deltas redraws the line at most every 120 ms and ends on the newest text', () => withFakeClock(() => {
  const { bubble, line } = makeBubble();
  bubble.setThought({ text: 'one', state: 'thinking' });
  bubble.setThought({ text: 'one two', state: 'thinking' });
  bubble.setThought({ text: 'one two three', state: 'thinking' });
  assert.equal(line.textContent, 'one', 'the deltas that follow within the window wait');
  advance(THOUGHT_UPDATE_MILLISECONDS);
  assert.equal(line.textContent, 'one two three');
}));

test('under reduced motion the line swaps at once and the bubble leaves without a fade', () => withFakeClock(() => {
  const { bubble, line } = makeBubble({ reducedMotion: true });
  bubble.setThought({ text: 'one', state: 'thinking' });
  bubble.setThought({ text: 'one two', state: 'thinking' });
  assert.equal(line.textContent, 'one two', 'no smoothing delay');
  advance(THOUGHT_LINGER_MILLISECONDS);
  assert.equal(bubble.element.hidden, true, 'hidden with no fade step');
}));

test('state idle, state done with no text and the off mode show no bubble', () => withFakeClock(() => {
  const { bubble, state } = makeBubble();
  bubble.setThought({ text: 'Working', state: 'working' });
  assert.equal(bubble.setThought({ text: 'Working', state: 'idle' }), false);
  advance(200);
  assert.equal(bubble.element.hidden, true);
  assert.equal(bubble.setThought({ text: '', state: 'done' }), false);
  state.mode = 'off';
  assert.equal(bubble.setThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(bubble.element.hidden, true);
  state.mode = 'partial';
  assert.throws(() => bubble.setThought({ text: 'x', state: 'dreaming' }), /thought state must be one of thinking, working, done, idle/);
}));

test('the bubble goes to the side of the tip that fits: left near the right edge, below near the top, and never past the viewport', () => {
  assert.deepEqual(chooseBubblePlacement([300, 300], 800, 600, 'partial'), { horizontal: 'right', vertical: 'above', maximumWidth: 240 });
  assert.equal(chooseBubblePlacement([760, 300], 800, 600, 'partial').horizontal, 'left');
  assert.equal(chooseBubblePlacement([300, 10], 800, 600, 'partial').vertical, 'below');
  assert.equal(chooseBubblePlacement([300, 10], 800, 600, 'verbose').vertical, 'below');
  const narrow = chooseBubblePlacement([100, 300], 260, 600, 'partial');
  assert.ok(narrow.maximumWidth <= 260 - 128 - 8 || narrow.horizontal === 'left');
  for (const x of [0, 40, 400, 700, 790]) {
    for (const mode of ['partial', 'verbose']) {
      const { horizontal, maximumWidth } = chooseBubblePlacement([x, 300], 800, 600, mode);
      const edge = horizontal === 'right' ? x + 28 + maximumWidth : x + 6 - maximumWidth;
      assert.ok(edge <= 800 && edge >= 0 - 1, `x ${x} ${mode}: the bubble stays inside`);
    }
  }
});

test('the bubble placement is written on the bubble from the tip and the viewport size', () => {
  const { presence, bubbleElement, controller } = makePresence({ viewportWidth: 800 });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  presence.setThought({ text: 'Hello there', state: 'thinking' });
  presence.place();
  assert.equal(bubbleElement.dataset.side, 'right');
  assert.equal(bubbleElement.dataset.vertical, 'above');
  controller.viewportWidth = 150;
  presence.place();
  assert.equal(bubbleElement.dataset.side, 'left', 'a narrower viewport moves it to the other side of the tip');
  presence.dispose();
});

test('a thought with no edit to point at flies the cursor in to a perch and flies it out when the bubble fades', () => withFakeClock(() => {
  const { presence, bubbleElement, line } = makePresence();
  assert.equal(presence.setThought({ text: 'Planning the scene', state: 'thinking', name: 'Claude' }), true);
  assert.equal(presence.element.hidden, false);
  assert.equal(presence.element.glides.length, 1, 'it flies in');
  assert.equal(line.textContent, 'Planning the scene');
  assert.equal(presence.element.children[1].textContent, 'Claude');
  assert.equal(bubbleElement.hidden, false);
  advance(THOUGHT_LINGER_MILLISECONDS + 200);
  assert.equal(bubbleElement.hidden, true);
  assert.equal(presence.element.glides.length, 2, 'it flies out once the bubble is gone');
  advance(2000);
  assert.equal(presence.element.hidden, true);
  presence.dispose();
}));

test('an edit walk keeps the bubble on the cursor and returns to the perch while the agent is still thinking', () => withFakeClock(() => {
  const { presence, bubbleElement } = makePresence();
  presence.setThought({ text: 'Moving the hero', state: 'working' });
  presence.show({ name: 'Claude', nodeIds: ['hero'] });
  assert.equal(presence.activeNodeId, 'hero');
  assert.equal(bubbleElement.hidden, false, 'the bubble rides along with the cursor');
  advance(1700);
  assert.equal(presence.element.hidden, false, 'with the thought still live the cursor goes back to its perch');
  assert.equal(presence.activeNodeId, null);
  presence.hide();
  assert.equal(presence.element.hidden, true);
  assert.equal(bubbleElement.hidden, true);
  presence.dispose();
}));

test('the off mode and a hidden cursor never show a bubble', () => withFakeClock(() => {
  const { presence, bubbleElement } = makePresence();
  presence.setThoughtMode('off');
  assert.equal(presence.setThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(presence.element.hidden, true, 'the cursor does not fly in for a bubble that is off');
  presence.setThoughtMode('partial');
  let cursorVisible = false;
  const handle = createAgentCursorHandle({ presence, isCursorVisible: () => cursorVisible });
  assert.equal(handle.setAgentThought({ text: 'Hello', state: 'thinking' }), false);
  assert.equal(bubbleElement.hidden, true);
  cursorVisible = true;
  assert.equal(handle.setAgentThought({ text: 'Hello', state: 'thinking' }), true);
  presence.setThoughtMode('off');
  assert.equal(presence.thoughtVisible, false, 'switching the setting off takes the bubble away at once');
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
  const pulseStart = css.indexOf('animation: crucible-studio-agent-thinking-pulse');
  const gateStart = css.indexOf('@media (prefers-reduced-motion: no-preference)', css.indexOf('crucible-studio-agent-thought {'));
  assert.ok(gateStart >= 0 && pulseStart > gateStart, 'the thinking pulse runs only where motion is allowed');
  assert.match(css.slice(pulseStart - 220, pulseStart), /not\(\[data-motion="reduced"\]\)[^{]*\[data-shown="true"\]/, 'and only while a bubble is shown');
  assert.doesNotMatch(css, /pointer-events:\s*auto/);
  presence.dispose();
}));

test('an agent kind without art keeps the pointer, one with art wears it, and frames follow the thought state', () => withFakeClock(() => {
  const { presence, artSlot } = makePresence();
  const pointerIcon = artSlot.children[0];
  assert.equal(presence.setAgentKind('some-new-agent'), false, 'unknown ids are fine and have no art');
  assert.equal(artSlot.children[0], pointerIcon);
  assert.equal(presence.element.dataset.mascot, undefined);
  registerAgentMascot('test-agent', {
    art: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>' },
    frames: { thinking: { url: './assets/test-agent-thinking.svg' } },
  });
  try {
    assert.equal(presence.setAgentKind('test-agent'), true);
    const [idleArt] = artSlot.children;
    assert.equal(idleArt.tagName, 'img');
    assert.match(idleArt.attributes.src, /^data:image\/svg\+xml;charset=utf-8,/);
    assert.equal(idleArt.attributes.alt, '');
    assert.equal(presence.element.dataset.mascot, 'test-agent');
    presence.setThought({ text: 'Hmm', state: 'thinking' });
    assert.equal(artSlot.children[0].attributes.src, './assets/test-agent-thinking.svg', 'the thinking frame');
    presence.setThought({ text: 'Hmm', state: 'working' });
    assert.match(artSlot.children[0].attributes.src, /^data:image\/svg\+xml/, 'a state without a frame falls back to the base art');
    presence.setAgentKind(null);
    assert.equal(artSlot.children[0], pointerIcon, 'no kind gives the pointer back');
  } finally {
    unregisterAgentMascot('test-agent');
  }
  presence.dispose();
}));

test('the Crucible pot is the one built-in mascot and is built from the brand mark, not drawn again', () => {
  const { presence, artSlot } = makePresence();
  assert.equal(presence.setAgentKind('crucible'), true);
  const [pot] = artSlot.children;
  assert.equal(pot.tagName, 'svg');
  assert.equal(pot.children.length, 7, 'one path per layer of the brand mark');
  assert.match(pot.children[0].attributes.class, /^crucible-studio-mark-/);
  for (const kind of ['claude-code', 'codex', 'opencode', 'gemini', 'cursor']) {
    assert.equal(resolveAgentMascot(kind), null, `${kind} ships no third-party art`);
  }
  presence.dispose();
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
  assert.equal(resolveAgentMascot('x1'), null);
});

test('the name tag stays inside the viewport: right of the tip, left of it near the right edge, cut only when neither side has room (#4104)', () => {
  assert.equal(chooseNameTagPlacement(300, 800, false).side, 'right');
  assert.equal(chooseNameTagPlacement(780, 800, false).side, 'left');
  const claudeTagWidth = 7 * 6 + 16;
  for (const hasMascot of [false, true]) {
    for (let x = 0; x <= 760; x += 10) {
      const { side, maximumWidth } = chooseNameTagPlacement(x, 800, hasMascot);
      const left = side === 'right' ? x + (hasMascot ? 0 : 19) : (hasMascot ? x + 28 : x) - maximumWidth;
      assert.ok(left >= 0 && left + maximumWidth <= 800, `x ${x}: the room of the ${side} side is inside the viewport`);
      assert.ok(maximumWidth >= claudeTagWidth, `x ${x}: room for a name like Claude`);
    }
  }
  const { presence, controller } = makePresence({ positions: { edge: [780, 200], middle: [300, 200] } });
  presence.show({ name: 'Claude', nodeIds: ['edge'] });
  assert.equal(presence.element.dataset.nameSide, 'left');
  assert.ok(Number.parseInt(presence.element.style['--studio-agent-name-room'], 10) <= controller.viewportWidth - 8);
  presence.show({ name: 'Claude', nodeIds: ['middle'] });
  assert.equal(presence.element.dataset.nameSide, 'right');
  presence.dispose();
});

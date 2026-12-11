import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_CLIP_PLANES, packClipPlanes } from '../src/clip-planes.js';
import { DEFAULT_KEYMAP_ACTIONS } from '../src/studio-keymap.js';
import { clipPlanesForDrag, clippedStandIn, createClipRegion, isClipDrag, pointIsInsideClipRegion } from '../src/studio-clip-region-state.js';
import { createViewState, enterLocalView, partsForViewState, viewStateKey } from '../src/studio-local-view-state.js';
import '../src/studio-clip-region.js';

// A camera at z = 10 looking down -z, orthographic style rays: the rectangle spans x -1..1 and y -1..1.
const RAYS = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => ({ origin: [x, y, 10], direction: [0, 0, -1] }));
const SCENE_CORNERS = [[-5, -5, -3], [5, 5, 3]];

function makeRegion() {
  return createClipRegion(clipPlanesForDrag(RAYS, SCENE_CORNERS));
}

test('a dragged rectangle makes six planes that keep the box under it and cut the rest', () => {
  const region = makeRegion();
  assert.equal(region.planes.length, 6);
  assert.ok(region.planes.length <= MAX_CLIP_PLANES);
  assert.equal(pointIsInsideClipRegion(region, [0, 0, 0]), true);
  assert.equal(pointIsInsideClipRegion(region, [0.9, -0.9, 2.5]), true);
  assert.equal(pointIsInsideClipRegion(region, [1.5, 0, 0]), false);
  assert.equal(pointIsInsideClipRegion(region, [0, -1.5, 0]), false);
  assert.equal(pointIsInsideClipRegion(region, [0, 0, 4]), false);
  assert.equal(pointIsInsideClipRegion(region, [0, 0, -4]), false);
  assert.doesNotThrow(() => packClipPlanes([...region.planes], new Float32Array(MAX_CLIP_PLANES * 4)));
});

test('a perspective drag keeps a wedge that widens with distance', () => {
  const rays = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => ({ origin: [0, 0, 10], direction: [x * 0.1, y * 0.1, -1] }));
  const region = createClipRegion(clipPlanesForDrag(rays, SCENE_CORNERS));
  assert.equal(pointIsInsideClipRegion(region, [0.5, 0, -2]), true);
  assert.equal(pointIsInsideClipRegion(region, [0.5, 0, 8]), false);
});

test('a drag that is a stray click or a line is refused, and a missing ray set says what to pass', () => {
  assert.equal(isClipDrag(10, 10, 12, 12), false);
  assert.equal(isClipDrag(10, 10, 100, 11), false);
  assert.equal(isClipDrag(10, 10, 100, 80), true);
  assert.throws(() => clipPlanesForDrag(RAYS.slice(0, 3), []), /one ray per corner/);
  assert.throws(() => createClipRegion([]), /at least one plane/);
});

test('the viewport draws a part through a stand-in that carries the planes and leaves the part alone', () => {
  const part = { name: 'hero', visible: true };
  const state = createViewState();
  assert.equal(partsForViewState([part], state)[0], part);
  state.clipRegion = makeRegion();
  const [drawn] = partsForViewState([part], state);
  assert.notEqual(drawn, part);
  assert.equal(drawn.clipPlanes, state.clipRegion.planes);
  assert.equal(drawn.name, 'hero');
  assert.equal('clipPlanes' in part, false);
  assert.equal(partsForViewState([part], state)[0], drawn, 'the stand-in is made once, because the renderer knows a part by identity');
});

test('a clip region and a local view work together: hidden parts stay hidden and every part is clipped', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }];
  const state = createViewState();
  state.localView = enterLocalView(nodes, ['a'], { eye: [0, 0, 5], target: [0, 0, 0] });
  state.clipRegion = makeRegion();
  const [first, second] = partsForViewState([{ name: 'a', visible: true }, { name: 'b', visible: true }], state);
  assert.equal(first.visible, true);
  assert.equal(second.visible, false);
  assert.ok(first.clipPlanes && second.clipPlanes);
});

test('the view key changes with the region, so the renderer replaces its parts', () => {
  const state = createViewState();
  const none = viewStateKey(state);
  state.clipRegion = makeRegion();
  const first = viewStateKey(state);
  state.clipRegion = makeRegion();
  assert.notEqual(first, none);
  assert.notEqual(viewStateKey(state), first);
  state.clipRegion = null;
  assert.equal(viewStateKey(state), none);
});

test('the stand-in of one region is not reused for another', () => {
  const part = { name: 'x' };
  assert.notEqual(clippedStandIn(part, makeRegion()), clippedStandIn(part, makeRegion()));
});

test('the keymap names the clip region command once, on a key no other normal action uses', () => {
  const matches = DEFAULT_KEYMAP_ACTIONS.filter(action => action.id === 'view.clipRegion');
  assert.equal(matches.length, 1);
  const [binding] = matches[0].bindings ?? [matches[0].binding];
  const same = DEFAULT_KEYMAP_ACTIONS.filter(action => action.id !== 'view.clipRegion' && (action.bindings ?? [action.binding]).some(other => other && other.code === binding?.code && Boolean(other.alt) === Boolean(binding?.alt) && Boolean(other.shift) === Boolean(binding?.shift) && Boolean(other.ctrl) === Boolean(binding?.ctrl)));
  assert.deepEqual(same.map(action => action.id), []);
});

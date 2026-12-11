import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_CLIP_PLANES, packClipPlanes } from '../src/clip-planes.js';
import { DEFAULT_KEYMAP_ACTIONS } from '../src/studio-keymap.js';
import { clipPlanesForDrag, clippedStandIn, createClipRegion, isClipDrag, nodeIsOutsideClipRegion, pointIsInsideClipRegion, raycastInRegion } from '../src/studio-clip-region-state.js';
import { createViewState, enterLocalView, partsForViewState, viewStateKey } from '../src/studio-local-view-state.js';
import '../src/studio-clip-region.js';

// A camera at z = 10 looking down -z, orthographic style rays: the rectangle spans x -1..1 and y -1..1.
const RAYS = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => ({ origin: [x, y, 10], direction: [0, 0, -1] }));

function makeRegion() {
  return createClipRegion(clipPlanesForDrag(RAYS));
}

test('a dragged rectangle makes four side planes that keep the column under it and cut the rest', () => {
  const region = makeRegion();
  assert.equal(region.planes.length, 4);
  assert.ok(region.planes.length <= MAX_CLIP_PLANES);
  assert.equal(pointIsInsideClipRegion(region, [0, 0, 0]), true);
  assert.equal(pointIsInsideClipRegion(region, [0.9, -0.9, 2.5]), true);
  assert.equal(pointIsInsideClipRegion(region, [1.5, 0, 0]), false);
  assert.equal(pointIsInsideClipRegion(region, [0, -1.5, 0]), false);
  assert.equal(pointIsInsideClipRegion(region, [0, 0, 40]), true, 'the box reaches through the whole scene in depth');
  assert.doesNotThrow(() => packClipPlanes([...region.planes], new Float32Array(MAX_CLIP_PLANES * 4)));
});

test('a perspective drag keeps a wedge that widens with distance', () => {
  const rays = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => ({ origin: [0, 0, 10], direction: [x * 0.1, y * 0.1, -1] }));
  const region = createClipRegion(clipPlanesForDrag(rays));
  assert.equal(pointIsInsideClipRegion(region, [0.5, 0, -2]), true);
  assert.equal(pointIsInsideClipRegion(region, [1.5, 0, 8]), false);
});

test('a drag that is a stray click or a line is refused, and a missing ray set says what to pass', () => {
  assert.equal(isClipDrag(10, 10, 12, 12), false);
  assert.equal(isClipDrag(10, 10, 100, 11), false);
  assert.equal(isClipDrag(10, 10, 100, 80), true);
  assert.throws(() => clipPlanesForDrag(RAYS.slice(0, 3)), /one ray per corner/);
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

// A query that answers the nearest of the boxes the ray crosses, like the scene query the controller uses.
function boxesQuery(boxes) {
  return {
    raycast(ray) {
      const hits = boxes.map(box => {
        const distance = (box.z - ray.origin[2]) / ray.direction[2];
        const x = ray.origin[0] + ray.direction[0] * distance;
        const y = ray.origin[1] + ray.direction[1] * distance;
        const inside = distance >= 0 && distance <= (ray.maxDistance ?? Infinity) && Math.abs(x - box.x) <= 0.5 && Math.abs(y) <= 0.5;
        return inside ? { id: box.id, distance, point: [x, y, box.z] } : null;
      }).filter(Boolean);
      return hits.sort((first, second) => first.distance - second.distance)[0] ?? null;
    },
  };
}

test('picking never reaches what the clip region cuts away', () => {
  const region = makeRegion();
  const query = boxesQuery([{ id: 'inside', x: 0, z: 0 }, { id: 'outside', x: 3, z: 0 }]);
  const down = { direction: [0, 0, -1] };
  assert.equal(raycastInRegion(query, { ...down, origin: [0, 0, 10] }, region).id, 'inside');
  assert.equal(raycastInRegion(query, { ...down, origin: [3, 0, 10] }, region), null);
  assert.equal(query.raycast({ ...down, origin: [3, 0, 10] }).id, 'outside', 'without the region the same ray hits it');
  assert.equal(raycastInRegion(query, { ...down, origin: [0, 0, 10] }, null).id, 'inside');
  assert.equal(raycastInRegion(query, { ...down, origin: [0, 0, 10] }, region).distance, 10, 'the distance still counts from the ray origin');
});

test('a part whose box lies wholly outside the region is not selectable by box or Select all', () => {
  const region = makeRegion();
  assert.equal(nodeIsOutsideClipRegion(region, { min: [3, -0.5, -0.5], max: [4, 0.5, 0.5] }), true);
  assert.equal(nodeIsOutsideClipRegion(region, { min: [0.5, -0.5, -0.5], max: [4, 0.5, 0.5] }), false);
  assert.equal(nodeIsOutsideClipRegion(region, null), false);
  assert.equal(nodeIsOutsideClipRegion(null, { min: [3, 0, 0], max: [4, 1, 1] }), false);
});

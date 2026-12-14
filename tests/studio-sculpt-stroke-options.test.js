import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh.js';
import { sculptMesh } from '../src/mesh-sculpt.js';
import {
  MAX_DABS_PER_EVENT,
  autoMaskRule,
  createStrokeOptions,
  faceNearestPoint,
  intersectRules,
  resamplePath,
  resampleSegment,
  ropeStep,
  stabilisePath,
  totalTurning,
} from '../src/studio-sculpt-stroke-options.js';
import {
  BUILT_IN_PRESETS,
  MAX_PRESET_NAME_LENGTH,
  MAX_USER_PRESETS,
  PRESET_STORAGE_KEY,
  createPresetStore,
  validatePresetName,
} from '../src/studio-sculpt-presets.js';

const zigzag = Array.from({ length: 21 }, (_, index) => [index * 0.1, index % 2 === 0 ? 0 : 0.08, 0]);

test('a rope of length zero follows the pointer exactly', () => {
  assert.deepEqual(stabilisePath(zigzag, 0), zigzag);
  assert.deepEqual(ropeStep([0, 0, 0], [1, 2, 3], 0), [1, 2, 3]);
});

test('the brush stays still inside the rope and is pulled along the line once it is taut', () => {
  assert.deepEqual(ropeStep([0, 0, 0], [0.5, 0, 0], 1), [0, 0, 0]);
  const pulled = ropeStep([0, 0, 0], [3, 0, 0], 1);
  assert.deepEqual(pulled, [2, 0, 0]);
});

test('a zigzag pointer path gives a brush path with less total turning', () => {
  const smooth = stabilisePath(zigzag, 0.3);
  assert.ok(totalTurning(smooth) < totalTurning(zigzag) * 0.5, `${totalTurning(smooth)} against ${totalTurning(zigzag)}`);
  const stiffer = stabilisePath(zigzag, 0.6);
  assert.ok(totalTurning(stiffer) <= totalTurning(smooth));
});

test('the stroke stops short on release: the brush ends no further than the rope from the last pointer point', () => {
  const rope = 0.25;
  const path = stabilisePath(zigzag, rope);
  const last = zigzag.at(-1);
  const end = path.at(-1);
  const gap = Math.hypot(last[0] - end[0], last[1] - end[1], last[2] - end[2]);
  assert.ok(gap > 0 && gap <= rope + 1e-9, `gap ${gap}`);
});

test('resampling puts a dab every spacing along the path and starts after the first point', () => {
  const { dabs, carry } = resamplePath([[0, 0, 0], [1, 0, 0]], 0.25);
  assert.deepEqual(dabs.map(dab => dab[0]), [0.25, 0.5, 0.75, 1]);
  assert.ok(Math.abs(carry) < 1e-9);
});

test('the leftover distance carries between pointer events, so many small moves equal one long move', () => {
  const whole = resamplePath([[0, 0, 0], [1, 0, 0]], 0.3).dabs;
  let carry = 0;
  const pieces = [];
  let from = [0, 0, 0];
  for (let step = 1; step <= 10; step++) {
    const to = [step / 10, 0, 0];
    const segment = resampleSegment(from, to, 0.3, carry);
    pieces.push(...segment.dabs);
    carry = segment.carry;
    from = to;
  }
  assert.equal(pieces.length, whole.length);
  pieces.forEach((dab, index) => assert.ok(Math.abs(dab[0] - whole[index][0]) < 1e-9));
});

test('one pointer event adds a bounded number of dabs and rejects a spacing of zero', () => {
  const segment = resampleSegment([0, 0, 0], [1000, 0, 0], 1);
  assert.equal(segment.dabs.length, MAX_DABS_PER_EVENT);
  assert.deepEqual(segment.reached, segment.dabs.at(-1), 'the path resumes from the last dab, not from the end it never reached');
  assert.throws(() => resampleSegment([0, 0, 0], [1, 0, 0], 0), RangeError);
});

test('a spacing that shrinks mid-stroke still gives finite dabs that only move forward', () => {
  const first = resampleSegment([0, 0, 0], [0.9, 0, 0], 1);
  assert.ok(first.carry > 0.8);
  const second = resampleSegment([0.9, 0, 0], [1.3, 0, 0], 0.1, first.carry);
  assert.ok(second.dabs.length > 0);
  let previous = 0.9;
  for (const dab of second.dabs) {
    assert.ok(dab.every(Number.isFinite));
    assert.ok(dab[0] >= previous - 1e-12 && dab[0] <= 1.3 + 1e-12);
    previous = dab[0];
  }
  const still = resampleSegment([1.3, 0, 0], [1.3, 0, 0], 0.1, second.carry);
  assert.deepEqual(still.dabs, []);
  assert.ok(Number.isFinite(still.carry) && still.carry <= 0.1);
});

test('stroke options clamp to their range and turn percents into lengths', () => {
  const options = createStrokeOptions();
  assert.equal(options.setSpacing(1), 5);
  assert.equal(options.setSpacing(900), 100);
  assert.equal(options.setStabilise(-4), 0);
  assert.equal(options.setStabilise(50), 50);
  assert.equal(options.ropeLengthFor(2), 3);
  assert.equal(options.spacingFor(2), 2);
  assert.throws(() => options.setSpacing(Number.NaN), TypeError);
});

function twoSeparateQuads() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 6, 1, 0, 5, 1, 0]),
    faceOffsets: new Uint32Array([0, 4, 8]),
    cornerVertices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7]),
    attributes: { point: {}, face: { face_set: { data: new Uint32Array([3, 7]), size: 1 } }, corner: {} },
  });
}

test('the face under the first dab is the nearest one, and auto-mask follows it', () => {
  const mesh = twoSeparateQuads();
  assert.equal(faceNearestPoint(mesh, [0.5, 0.5, 0.2]), 0);
  assert.equal(faceNearestPoint(mesh, [5.5, 0.5, 0.2]), 1);
  assert.equal(autoMaskRule(mesh, [5.5, 0.5, 0], {}), null);
  assert.deepEqual(autoMaskRule(mesh, [5.5, 0.5, 0], { connected: true }), { linked: { faces: [1] } });
  assert.deepEqual(autoMaskRule(mesh, [0.5, 0.5, 0], { faceSet: true }), { faceSet: 3 });
  assert.deepEqual(autoMaskRule(mesh, [0.5, 0.5, 0], { connected: true, faceSet: true }), { and: [{ linked: { faces: [0] } }, { faceSet: 3 }] });
});

test('auto-mask finds no face set on a mesh without one and the rule keeps a stroke on its own part', () => {
  const mesh = twoSeparateQuads();
  const bare = createMeshData({ positions: mesh.positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices });
  assert.equal(autoMaskRule(bare, [0, 0, 0], { faceSet: true }), null);
  const rule = autoMaskRule(mesh, [0.5, 0.5, 0], { connected: true });
  const { mesh: result } = sculptMesh(mesh, { select: rule, strokes: [{ type: 'inflate', center: [3, 0.5, 0], radius: 4, strength: 0.5 }] });
  assert.notEqual(result.positions[2], 0, 'the part under the first dab moved');
  assert.equal(result.positions[14], 0, 'the far part did not move');
  assert.deepEqual(intersectRules({ a: 1 }, null), { a: 1 });
  assert.deepEqual(intersectRules({ a: 1 }, { b: 2 }), { and: [{ a: 1 }, { b: 2 }] });
});

const sanitize = settings => (settings && typeof settings.brush === 'string' ? { ...settings } : null);
const goodSettings = { brush: 'draw', radius: 0.3, strength: 0.4, spacingPercent: 20, stabilisePercent: 10, autoMaskConnected: false, autoMaskFaceSet: true };

function memoryStorage() {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), map };
}

test('preset names are trimmed, capped and plain text', () => {
  assert.equal(validatePresetName('  Rock  '), 'Rock');
  assert.throws(() => validatePresetName('   '), /at least one/);
  assert.throws(() => validatePresetName('x'.repeat(MAX_PRESET_NAME_LENGTH + 1)), /at most 32/);
  assert.throws(() => validatePresetName('a\nb'), /control/);
  assert.throws(() => validatePresetName(5), TypeError);
});

test('a preset saves, lists, applies, renames and deletes; built-ins stay fixed', () => {
  const store = createPresetStore({ sanitize });
  assert.equal(store.list().filter(preset => preset.builtIn).length, BUILT_IN_PRESETS.length);
  store.save('Rock', goodSettings);
  assert.deepEqual(store.get('rock').settings, goodSettings);
  assert.throws(() => store.save('block IN', goodSettings), /built-in/);
  store.save('Moss', goodSettings);
  assert.throws(() => store.rename('Moss', 'rock'), /exists/);
  assert.equal(store.rename('Moss', 'Lichen'), 'Lichen');
  assert.equal(store.get('Moss'), null);
  assert.throws(() => store.rename('Block in', 'Other'), /built-in/);
  assert.throws(() => store.remove('Block in'), /built-in/);
  assert.equal(store.remove('Lichen'), true);
  assert.throws(() => store.remove('Lichen'), /No saved preset/);
});

test('the number of saved presets is bounded', () => {
  const store = createPresetStore({ sanitize });
  for (let index = 0; index < MAX_USER_PRESETS; index++) store.save(`Preset ${index}`, goodSettings);
  assert.throws(() => store.save('One more', goodSettings), /At most 24/);
  store.save('Preset 3', { ...goodSettings, radius: 0.9 });
  assert.equal(store.get('Preset 3').settings.radius, 0.9, 'saving an existing name replaces it');
});

test('presets persist in the given storage and damaged stored entries are dropped', () => {
  const storage = memoryStorage();
  createPresetStore({ storage, sanitize }).save('Rock', goodSettings);
  assert.ok(storage.map.has(PRESET_STORAGE_KEY));
  assert.equal(createPresetStore({ storage, sanitize }).get('Rock').settings.brush, 'draw');
  storage.setItem(PRESET_STORAGE_KEY, JSON.stringify([{ name: 'Fine', settings: goodSettings }, { name: '', settings: goodSettings }, { name: 'Bad', settings: null }, 7]));
  const reloaded = createPresetStore({ storage, sanitize });
  assert.deepEqual(reloaded.list().filter(preset => !preset.builtIn).map(preset => preset.name), ['Fine']);
  storage.setItem(PRESET_STORAGE_KEY, '{broken');
  assert.equal(createPresetStore({ storage, sanitize }).list().filter(preset => !preset.builtIn).length, 0);
  assert.throws(() => createPresetStore({}), TypeError);
});

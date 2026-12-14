import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bakeCloth, createCloth, CLOTH_PRESETS } from '../src/cloth.js';

function digest(frames) {
  return createHash('sha256').update(Buffer.from(frames.buffer, frames.byteOffset, frames.byteLength)).digest('hex');
}

function strip(columns, rows, spacing) {
  const positions = new Float64Array(columns * rows * 3);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      positions.set([column * spacing, 2 - row * spacing, 0], (row * columns + column) * 3);
    }
  }
  const triangles = [];
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const corner = row * columns + column;
      triangles.push(corner, corner + columns, corner + 1, corner + 1, corner + columns, corner + columns + 1);
    }
  }
  return { positions, triangles: Uint32Array.from(triangles) };
}

function flatSheet(side) {
  const positions = new Float64Array(side * side * 3);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) positions.set([column * 0.1, 2, row * 0.1], (row * side + column) * 3);
  }
  const triangles = [];
  for (let row = 0; row < side - 1; row++) {
    for (let column = 0; column < side - 1; column++) {
      const corner = row * side + column;
      triangles.push(corner, corner + side, corner + 1, corner + 1, corner + side, corner + side + 1);
    }
  }
  return { positions, triangles: Uint32Array.from(triangles), pinned: Array.from({ length: side }, (_, column) => column) };
}

// A UV sphere, counterclockwise seen from outside.
function sphereMesh(radius, segments, rings) {
  const positions = [0, radius, 0];
  for (let ring = 1; ring < rings; ring++) {
    const polar = Math.PI * ring / rings;
    for (let segment = 0; segment < segments; segment++) {
      const azimuth = 2 * Math.PI * segment / segments;
      positions.push(radius * Math.sin(polar) * Math.cos(azimuth), radius * Math.cos(polar), radius * Math.sin(polar) * Math.sin(azimuth));
    }
  }
  positions.push(0, -radius, 0);
  const bottom = positions.length / 3 - 1;
  const triangles = [];
  const at = (ring, segment) => 1 + (ring - 1) * segments + (segment % segments);
  for (let segment = 0; segment < segments; segment++) {
    triangles.push(0, at(1, segment + 1), at(1, segment));
    triangles.push(bottom, at(rings - 1, segment), at(rings - 1, segment + 1));
  }
  for (let ring = 1; ring < rings - 1; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      triangles.push(at(ring, segment), at(ring, segment + 1), at(ring + 1, segment));
      triangles.push(at(ring, segment + 1), at(ring + 1, segment + 1), at(ring + 1, segment));
    }
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}

function meanRadius(positions) {
  const count = positions.length / 3;
  let sum = 0;
  for (let particle = 0; particle < count; particle++) {
    sum += Math.hypot(positions[particle * 3], positions[particle * 3 + 1], positions[particle * 3 + 2]);
  }
  return sum / count;
}

function hangingStripBottom(options) {
  const { positions, triangles } = strip(4, 9, 0.1);
  const cloth = createCloth(positions, triangles, { pinned: [0, 1, 2, 3], gravity: [0, 0, 0], damping: 5, ...options });
  for (let frame = 0; frame < 240; frame++) cloth.step(1 / 60);
  return cloth.positions[(4 * 9 - 1) * 3 + 1];
}

test('options left out bake the same bytes as origin/main', () => {
  const { positions, triangles, pinned } = flatSheet(6);
  const defaults = bakeCloth(positions, triangles, { pinned, frameCount: 30 });
  assert.equal(digest(defaults.frames), '73f27a3abffcffee72465839a40277f42b1b655d659614238e46d3461e11940a');
  const tuned = bakeCloth(positions, triangles, { pinned, frameCount: 30, wind: [1, 0, 0.5], bend: 0.2, stiffness: 0.8, damping: 0.5, density: 0.3 });
  assert.equal(digest(tuned.frames), 'ea762ad33ff6992037300ae14a6b45c6229a1198ca2226a074c6c070e15cb8ec');
  const explicitZero = bakeCloth(positions, triangles, { pinned, frameCount: 30, shrink: 0, pressure: 0 });
  assert.equal(digest(explicitZero.frames), digest(defaults.frames));
});

test('shrink pulls a strip tight by the shrink ratio and a negative value lets it hang loose', () => {
  // With no gravity, the pinned top row at y = 2 and every rest length 0.9 of the spacing, the strip settles about 0.9 of its length.
  const restLength = 0.8;
  const relaxed = 2 - hangingStripBottom({ shrink: 0 });
  const tight = 2 - hangingStripBottom({ shrink: 0.1 });
  const loose = 2 - hangingStripBottom({ shrink: -0.1 });
  assert.ok(Math.abs(relaxed - restLength) < 0.001, `no shrink keeps the length, found ${relaxed}`);
  assert.ok(tight / relaxed > 0.88 && tight / relaxed < 0.92, `shrink 0.1 gives 0.88 to 0.92 of the length, found ${tight / relaxed}`);
  assert.ok(loose / relaxed > 1.08 && loose / relaxed < 1.12, `shrink -0.1 gives 1.08 to 1.12 of the length, found ${loose / relaxed}`);
});

test('pressure inflates a closed sphere of cloth and a negative pressure shrinks it', () => {
  const { positions, triangles } = sphereMesh(0.5, 12, 8);
  const meanAfter = pressure => {
    const cloth = createCloth(positions, triangles, { gravity: [0, 0, 0], pressure, stiffness: 0.5, density: 0.2, damping: 2 });
    for (let frame = 0; frame < 90; frame++) cloth.step(1 / 60);
    return meanRadius(cloth.positions);
  };
  const rest = meanRadius(positions);
  const none = meanAfter(0);
  const inflated = meanAfter(100);
  const deflated = meanAfter(-100);
  assert.ok(Math.abs(none - rest) < 1e-4, `no pressure keeps the radius, found ${none} for ${rest}`);
  assert.ok(inflated > rest * 1.02, `positive pressure grows the mean radius from ${rest} to over ${rest * 1.02}, found ${inflated}`);
  assert.ok(deflated < rest * 0.97, `negative pressure shrinks the mean radius to under ${rest * 0.97}, found ${deflated}`);
});

test('a preset fills its documented values and an explicit option wins', () => {
  assert.deepEqual(CLOTH_PRESETS.silk, { stiffness: 0.6, bend: 0.02, damping: 0.2, density: 0.06 });
  assert.deepEqual(CLOTH_PRESETS.cotton, { stiffness: 0.8, bend: 0.1, damping: 0.3, density: 0.15 });
  assert.deepEqual(CLOTH_PRESETS.denim, { stiffness: 0.95, bend: 0.3, damping: 0.5, density: 0.4 });
  assert.deepEqual(CLOTH_PRESETS.leather, { stiffness: 0.98, bend: 0.5, damping: 0.8, density: 0.9 });
  assert.deepEqual(CLOTH_PRESETS.rubber, { stiffness: 0.99, bend: 0.35, damping: 1.5, density: 1.2 });
  const { positions, triangles, pinned } = flatSheet(5);
  const options = { pinned, frameCount: 20 };
  const preset = bakeCloth(positions, triangles, { ...options, preset: 'denim' });
  const spelled = bakeCloth(positions, triangles, { ...options, stiffness: 0.95, bend: 0.3, damping: 0.5, density: 0.4 });
  assert.equal(digest(preset.frames), digest(spelled.frames));
  const overridden = bakeCloth(positions, triangles, { ...options, preset: 'denim', damping: 0.1 });
  const spelledOverride = bakeCloth(positions, triangles, { ...options, stiffness: 0.95, bend: 0.3, damping: 0.1, density: 0.4 });
  assert.equal(digest(overridden.frames), digest(spelledOverride.frames));
  assert.notEqual(digest(overridden.frames), digest(preset.frames));
  assert.equal(createCloth(positions, triangles, { preset: 'leather' }).particleMass, createCloth(positions, triangles, { density: 0.9 }).particleMass);
});

test('bad input names the value and what to pass', () => {
  const { positions, triangles } = flatSheet(4);
  assert.throws(() => createCloth(positions, triangles, { preset: 'velvet' }), /preset must be one of silk, cotton, denim, leather, rubber; found "velvet"/);
  assert.throws(() => createCloth(positions, triangles, { preset: 3 }), /found 3/);
  assert.throws(() => createCloth(positions, triangles, { shrink: 0.9 }), /shrink must be a number from -0\.5 to 0\.5.*found 0\.9/);
  assert.throws(() => createCloth(positions, triangles, { shrink: Number.NaN }), /shrink.*found NaN/);
  assert.throws(() => createCloth(positions, triangles, { pressure: 500 }), /pressure must be a number from -100 to 100.*found 500/);
  assert.throws(() => createCloth(positions, triangles, { pressure: '3' }), /pressure.*found 3/);
});

test('shrink, pressure and presets bake the same bytes every run', () => {
  const { positions, triangles } = sphereMesh(0.5, 12, 8);
  const options = { preset: 'rubber', shrink: 0.05, pressure: 20, frameCount: 20 };
  const first = bakeCloth(positions, triangles, options);
  const second = bakeCloth(positions, triangles, options);
  assert.equal(digest(first.frames), digest(second.frames));
  assert.notEqual(digest(first.frames.subarray(0, positions.length)), digest(first.frames.subarray(-positions.length)));
});

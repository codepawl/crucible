import assert from 'node:assert/strict';
import test from 'node:test';
import { createSurfaceFilm, createSolidShell } from '../src/glaze-webgpu.js';

const positions = [0, .001, 0, .001, 0, 0, 0, .001, .001, .001, 0, .001];
const indices = [0, 1, 2, 2, 1, 3];

test('conserve film and return excess to the original bead at saturation', () => {
  const film = createSurfaceFilm({ positions, indices, capacity: .00005 });
  const input = 1e-9;
  const excess = film.deposit([0, .001, 0], input, .005);
  assert.ok(excess > 0 && excess < input);
  film.advance(.5);
  assert.ok(Math.abs(film.volume + excess - input) < 1e-20);
  assert.ok(film.depth.every(value => value >= 0 && value <= .000050001));
  film.reset();
  assert.equal(film.volume, 0);
  assert.ok(film.depth.every(value => value === 0));
});

test('a moving slope carries water downhill and a duplicated seam shares depth', () => {
  const moving = [...positions, ...positions.slice(0, 3)];
  const film = createSurfaceFilm({ positions: moving, indices, surfaceTension: 0 });
  film.deposit([0, .001, 0], 1e-11, .0001);
  film.advance(.01);
  assert.ok(film.depth[1] > 0);
  assert.equal(film.depth[0], film.depth[4]);
  const prior = film.depth[0];
  moving[1] = -.002;
  moving[13] = -.002;
  film.advance(.01);
  assert.ok(film.depth[0] > prior);
  assert.ok(Math.abs(film.volume - 1e-11) < 1e-22);
});

test('evaporation dries the mesh without negative depths and invalid input fails', () => {
  const film = createSurfaceFilm({ positions, indices, evaporation: .001 });
  film.deposit([0, .001, 0], 1e-12, .001);
  film.advance(1);
  assert.equal(film.volume, 0);
  assert.throws(() => film.deposit([NaN, 0, 0], 1e-12, .001));
  assert.throws(() => createSurfaceFilm({ positions, indices: [0, 1, 99] }));
});

test('a vertical rock face blocks every intersected cell without filling its bounding box', () => {
  const wall = { positions: [1.3, .1, .1, 1.3, 3.9, .1, 1.3, .1, 3.9], indices: [0, 1, 2] };
  const grid = { size: [4, 4, 4], origin: [0, 0, 0], cellSize: 1, meshes: [wall] };
  const solid = createSolidShell(grid);
  for (let y = 0; y < 4; y++) assert.equal(solid[1 + 4 * y], 1);
  assert.equal(solid[1 + 3 * 4 + 3 * 16], 0);
  assert.equal(solid[2], 0);
  assert.throws(() => createSolidShell({ ...grid, cellSize: 0 }));
});

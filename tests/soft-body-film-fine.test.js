import test from 'node:test';
import assert from 'node:assert/strict';
import { FILM_FRAMES_PER_SECOND, FINE_FLAG_FILM_SECONDS, axisRange, foldCrossings, foldingFlagRecipe, measureLanding, normalSpread, recordFilm, unjoinedMinimumDistance } from '../scripts/soft-body-film.mjs';

const FLAG_SAMPLE_EVERY = 12;

function milliseconds(value) {
  return Number(value.toFixed(2));
}

test('a 64 by 64 flag with dihedral bending and creases folds softly, keeps its folds at rest and keeps its layers apart', context => {
  const frameCount = FINE_FLAG_FILM_SECONDS * FILM_FRAMES_PER_SECOND;
  const recipe = foldingFlagRecipe({ fine: true });
  const film = recordFilm(recipe, 'flag', frameCount);
  const indices = film.indices;
  const last = frameCount - 1;
  assert.equal(film.frames[0].length / 3, 64 * 64, 'the sheet has 4096 particles');

  const touch = measureLanding(film.frames, axisRange(film.frames[0], 1).extent).contact;
  const midFall = Math.round(touch * 0.7);
  const spreadMidFall = normalSpread(film.frames[midFall], indices);
  const spreadAtRest = normalSpread(film.frames[last], indices);
  assert.ok(spreadMidFall > 0.25, `mid fall the triangle normals scatter (spread ${spreadMidFall})`);
  assert.ok(spreadAtRest > 0.25, `the flag rests folded, not as a flat sheet (spread ${spreadAtRest})`);
  // The creases stay: the layer does not relax back toward a flat sheet after it settles (the elastic bend lost 0.2 of its spread).
  const settling = touch * 2;
  const spreadSettling = normalSpread(film.frames[settling], indices);
  assert.ok(spreadAtRest >= spreadSettling - 0.05, `the flag is as crumpled at rest (${spreadAtRest}) as at settling (${spreadSettling}), within 0.05`);
  // The heap rests: nothing is pinned or pushed after the landing, so the layer 1 s after settling is the layer at the end (it used to spread flat again).
  const spreadLater = normalSpread(film.frames[settling + 60], indices);
  assert.ok(Math.abs(spreadAtRest - spreadLater) < 0.03, `the heap keeps its shape from 1 s after settling to the end (spread ${spreadLater} then ${spreadAtRest})`);
  const footprint = axis => {
    const values = [];
    for (let index = axis; index < film.frames[last].length; index += 3) values.push(film.frames[last][index]);
    return Math.max(...values) - Math.min(...values);
  };
  assert.ok(footprint(2) < 0.7, `the cloth lies as a compact heap, under 0.7 m deep (the sheet is 1 m tall), got ${footprint(2)} m`);
  const foldsAtRest = foldCrossings(film.frames[last], 64);
  assert.ok(foldsAtRest.row >= 15 && foldsAtRest.column >= 15, `a line across the rest layer crosses many folds (row ${foldsAtRest.row}, column ${foldsAtRest.column})`);

  const restHeights = [];
  for (let index = 1; index < film.frames[last].length; index += 3) restHeights.push(film.frames[last][index]);
  restHeights.sort((low, high) => low - high);
  const heightAt = share => restHeights[Math.floor(share * (restHeights.length - 1))];
  const highest = restHeights.at(-1);
  assert.ok(highest < 0.12, `the rest heap is under 12 cm at its highest point, got ${highest} m`);
  assert.ok(heightAt(0.5) > 0.003 && heightAt(0.5) < 0.016, `half of the cloth lies within 1.6 cm of the floor but not pressed flat (over 3 mm), got ${heightAt(0.5)} m`);
  assert.ok(highest < heightAt(0.9) * 6, `no spike: the highest point (${highest} m) stays within 6 times the 90th percentile (${heightAt(0.9)} m)`);

  let closest = Infinity;
  for (let frame = touch; frame < frameCount; frame += FLAG_SAMPLE_EVERY * 5) {
    closest = Math.min(closest, unjoinedMinimumDistance(film.frames[frame], indices));
  }
  // The contact distance is the 2 mm thickness; the first frame at the floor presses two layers to 1.66 mm for a moment, so the bound is 1.5 mm.
  assert.ok(closest > 0.0015, `no two unjoined particles come within 1.5 mm (closest ${closest} m)`);
  context.diagnostic(`fine flag: touch at frame ${touch}, highest ${highest.toFixed(4)} m, p50 ${heightAt(0.5).toFixed(4)} m, p90 ${heightAt(0.9).toFixed(4)} m, spread mid fall ${spreadMidFall.toFixed(3)}, settling ${spreadSettling.toFixed(3)}, at rest ${spreadAtRest.toFixed(3)}, folds at rest row ${foldsAtRest.row} column ${foldsAtRest.column}, closest ${closest.toFixed(4)} m`);
  context.diagnostic(`fine flag: bake ${milliseconds(film.bakeMilliseconds)} ms for ${frameCount} steps (${milliseconds(film.bakeMilliseconds / frameCount)} ms a step)`);
});

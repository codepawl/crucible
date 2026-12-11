// Straight stairs of a floorPlan: one closed solid per flight, with a tread and a riser for every step. A flight runs from
// `from` to `to` on the plan, rises `rise` metres over `steps` steps and is `width` wide, centred on that line.

import { invalidField } from './field-error.js';
import { plainRecord, planPoint, numberWithin, listOf } from './floor-plan-layout.js';

export const STAIR_LIMITS = Object.freeze({
  maximumStairs: 32,
  maximumSteps: 200,
  width: [0.4, 10],
  defaultWidth: 1,
  rise: [0.1, 20],
  riser: [0.1, 0.25],
  defaultMaximumRiser: 0.18,
  minimumTread: 0.22,
  minimumRun: 0.1,
});

const UP = [0, 1, 0];
const DOWN = [0, -1, 0];
const VERTICES_PER_STEP = 30;
const VERTICES_PER_FLIGHT = 30;
const FLOAT_SLACK = 1e-9;

function resolveStepCount(stair, path, rise, run) {
  const { riser, minimumTread, maximumSteps, defaultMaximumRiser } = STAIR_LIMITS;
  if (stair.steps !== undefined && stair.maxRiser !== undefined) {
    throw invalidField(`${path}.maxRiser`, stair.maxRiser, 'either steps or maxRiser, not both: steps sets the count, maxRiser derives it');
  }
  if (stair.steps !== undefined) {
    const fewest = Math.ceil(rise / riser[1] - FLOAT_SLACK);
    const most = Math.floor(rise / riser[0] + FLOAT_SLACK);
    if (!Number.isInteger(stair.steps) || stair.steps < fewest || stair.steps > Math.min(most, maximumSteps)) {
      throw invalidField(`${path}.steps`, stair.steps, `a whole number from ${fewest} to ${Math.min(most, maximumSteps)} so each riser (rise ${rise} / steps) stays from ${riser[0]} to ${riser[1]} m`);
    }
    return stair.steps;
  }
  const maxRiser = numberWithin(stair.maxRiser ?? defaultMaximumRiser, `${path}.maxRiser`, riser, defaultMaximumRiser);
  const derived = Math.ceil(rise / maxRiser - FLOAT_SLACK);
  if (derived > maximumSteps) {
    throw invalidField(`${path}.rise`, rise, `a rise of at most ${maximumSteps * maxRiser} m for maxRiser ${maxRiser}, or a larger maxRiser`);
  }
  const count = Math.max(derived, 1);
  if (run / count < minimumTread - FLOAT_SLACK) {
    throw invalidField(`${path}.to`, stair.to, `an end point at least ${Math.round(count * minimumTread * 1e6) / 1e6} m from from for ${count} steps (tread at least ${minimumTread} m), or a larger maxRiser for fewer steps`);
  }
  return count;
}

function resolveStair(stair, index, planHeight) {
  const path = `floorPlan.stairs[${index}]`;
  plainRecord(stair, path, ['from', 'to', 'width', 'rise', 'steps', 'maxRiser']);
  const from = planPoint(stair.from, `${path}.from`);
  const to = planPoint(stair.to, `${path}.to`);
  const run = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (run < STAIR_LIMITS.minimumRun) {
    throw invalidField(`${path}.to`, stair.to, `a point at least ${STAIR_LIMITS.minimumRun} m from from ${JSON.stringify(from)}, the direction and run of the flight`);
  }
  const width = numberWithin(stair.width ?? STAIR_LIMITS.defaultWidth, `${path}.width`, STAIR_LIMITS.width, STAIR_LIMITS.defaultWidth);
  const rise = numberWithin(stair.rise ?? planHeight, `${path}.rise`, STAIR_LIMITS.rise, planHeight);
  const steps = resolveStepCount(stair, path, rise, run);
  const tread = run / steps;
  if (tread < STAIR_LIMITS.minimumTread - FLOAT_SLACK) {
    throw invalidField(`${path}.to`, stair.to, `an end point at least ${Math.round(steps * STAIR_LIMITS.minimumTread * 1e6) / 1e6} m from from for ${steps} steps (tread at least ${STAIR_LIMITS.minimumTread} m), or fewer steps`);
  }
  return { from, direction: [(to[0] - from[0]) / run, (to[1] - from[1]) / run], width, rise, steps, tread, riser: rise / steps };
}

/** Checks the stairs list of a floorPlan record and returns every flight with its step count, tread and riser. */
export function resolveStairs(value, planHeight) {
  const list = listOf(value ?? [], 'floorPlan.stairs', STAIR_LIMITS.maximumStairs, '[{ "from": [1, 1], "to": [5, 1], "rise": 2.7 }]');
  return list.map((stair, index) => resolveStair(stair, index, planHeight));
}

export function stairVertexEstimate(stairs) {
  return stairs.reduce((total, stair) => total + stair.steps * VERTICES_PER_STEP + VERTICES_PER_FLIGHT, 0);
}

// One column of a side: its left edge is split where the riser starts, so it meets the column before it with no gap.
function addSideColumn(builder, at, sideways, outward, [start, end], [below, top]) {
  builder.addTriangle(at(start, sideways, 0), at(end, sideways, 0), at(start, sideways, below), outward);
  builder.addTriangle(at(end, sideways, 0), at(end, sideways, top), at(start, sideways, below), outward);
  builder.addTriangle(at(start, sideways, below), at(end, sideways, top), at(start, sideways, top), outward);
}

/** Adds one closed flight of solid steps to a mesh builder. */
export function addStair(builder, stair) {
  const [originX, originZ] = stair.from;
  const [directionX, directionZ] = stair.direction;
  const leftX = -directionZ;
  const leftZ = directionX;
  const half = stair.width / 2;
  const at = (along, sideways, height) => [originX + directionX * along + leftX * sideways, height, originZ + directionZ * along + leftZ * sideways];
  const forward = [directionX, 0, directionZ];
  const backward = [-directionX, 0, -directionZ];
  const left = [leftX, 0, leftZ];
  const right = [-leftX, 0, -leftZ];
  const length = stair.steps * stair.tread;
  for (let step = 1; step <= stair.steps; step++) {
    const start = (step - 1) * stair.tread;
    const end = step * stair.tread;
    const top = step * stair.riser;
    const below = (step - 1) * stair.riser;
    builder.addQuad(at(start, -half, below), at(start, half, below), at(start, half, top), at(start, -half, top), backward);
    builder.addQuad(at(start, -half, top), at(end, -half, top), at(end, half, top), at(start, half, top), UP);
  }
  builder.addQuad(at(length, -half, 0), at(length, half, 0), at(length, half, stair.rise), at(length, -half, stair.rise), forward);
  for (let step = 1; step <= stair.steps; step++) {
    const start = (step - 1) * stair.tread;
    const end = step * stair.tread;
    builder.addQuad(at(start, -half, 0), at(end, -half, 0), at(end, half, 0), at(start, half, 0), DOWN);
    for (const [sideways, outward] of [[half, left], [-half, right]]) {
      addSideColumn(builder, at, sideways, outward, [start, end], [(step - 1) * stair.riser, step * stair.riser]);
    }
  }
}

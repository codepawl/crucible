// Waves can rewrite their index buffer on every seek. Wind and swell run even without a seek. Measure those
// faces at draw time and split the existing index stream into runs, without changing the live mesh or its VAO.
import { depthLayerOf, flushOrderOf, frameFlushes, MAXIMUM_FLUSH_RANK } from './depth-layer.js';
import { combinedBounds, drawnRanks, nearBox, POSE_BUDGET, selectContacts } from './flush-contacts.js';
import { resolveFlushSteps } from './flush-resolve.js';
import { drainSteps } from './flush-search-runner.js';
import { DEFORMING_TAGS, isDeformingPart, worldBounds } from './flush-search.js';
import { isLiveGeometry } from './live-geometry.js';
import { loopPhaseTime, loopSecondsOf, snapAngularFrequency } from './seamless-loop.js';

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const MAX_FRAME_DRAWS = 512;

// A matching host pose avoids reading deformed positions back from the GPU.
const crowdSamplers = new WeakMap();

export function setCrowdFlushSampler(crowd, sample) {
  if (!crowd || typeof crowd !== 'object' || (sample !== null && typeof sample !== 'function')) {
    throw new TypeError('Pass the crowd object and a world position function, or null to remove it.');
  }
  if (sample) crowdSamplers.set(crowd, sample);
  else crowdSamplers.delete(crowd);
}

export function sampleCrowd(part, frame) {
  const positions = crowdSamplers.get(part.crowd)?.(part, frame);
  if (positions == null) return null;
  if (!(positions instanceof Float32Array) || positions.length !== part.geometry.positions.length || !positions.every(Number.isFinite)) {
    throw new TypeError('Return one finite world XYZ per crowd vertex in a Float32Array, or null to skip this frame.');
  }
  return positions;
}

function clock(frame, effect) {
  const period = loopSecondsOf(frame, effect);
  const time = frame.time ?? 0;
  const seconds = period ? loopPhaseTime(time, period) : time;
  return (rate, minimumTurns = 1) => seconds * (period ? snapAngularFrequency(rate, period, { minimumTurns }) : rate);
}

// Mirror grassWind and windOffset in world-material-shader.js. UV.x also carries a blade's length in mm.
function windAt(frame, heading, scale) {
  const phase = clock(frame, 'wind');
  const swayPhase = phase(1.2);
  const flutterPhase = phase(3.1);
  const gustPhase = phase(1.7);
  const wanderPhase = phase(0.23, 0);
  const bladePhase = phase(4.7);
  const strength = (frame.wind ?? 0.3) * scale;
  const cosine = Math.cos(heading);
  const sine = Math.sin(heading);
  const dx = 0.94 * cosine - 0.34 * sine;
  const dz = 0.94 * sine + 0.34 * cosine;
  return (out, offset, local, u, v, grass) => {
    const x = out[offset];
    const z = out[offset + 2];
    const tip = Math.min(1, Math.max(0, 1 - v));
    if (grass && u > -0.5) {
      const bend = tip * tip * (u < 2 ? 1 : Math.floor(u * 0.5) * 0.001 / 0.6);
      const gust = 0.5 + 0.5 * Math.sin((x * dx + z * dz) * 0.32 - gustPhase + 2 * Math.sin(x * 0.05 - z * 0.04 + wanderPhase));
      const push = (0.3 + 0.7 * gust * gust) * strength;
      const flutter = Math.sin(bladePhase + x * 2.3 + z * 1.9) * strength;
      out[offset] += (dx * (push * 0.42 + flutter * 0.05) - dz * flutter * 0.04) * bend;
      out[offset + 1] -= push * 0.14 * bend;
      out[offset + 2] += (dz * (push * 0.42 + flutter * 0.05) + dx * flutter * 0.04) * bend;
      return;
    }
    const y = local[offset + 1];
    const reach = Math.min(Math.max(y + 0.5, 0), 2.5) * (1 + 0.3 * Math.min(Math.hypot(local[offset], local[offset + 2]), 3));
    const sway = Math.sin(swayPhase + z * 0.31 + x * 0.17) * strength * 0.1 * reach;
    const flutter = Math.sin(flutterPhase + x * 1.7 + z * 1.3 + y * 2) * strength * 0.08 * tip;
    out[offset] += cosine * (sway + flutter) - sine * flutter * 0.6;
    out[offset + 2] += sine * (sway + flutter) + cosine * flutter * 0.6;
  };
}

/** The world position the colour vertex shader writes for a world material. */
export function framePositions(part, frame, heading, environment) {
  const { positions, uvs, lightUvs } = part.geometry;
  const missingUv = lightUvs ? 0 : -1;
  const { tag, windScale = 1 } = part.material;
  const matrix = part.matrix;
  const out = new Float32Array(positions.length);
  const wind = tag === 'grass' || tag === 'foliage' ? windAt(frame, heading, windScale) : null;
  const water = clock(frame, 'water');
  const first = water(0.8);
  const second = water(1);
  const expansion = 0.03 + (frame.explosionProgress ?? 1) * 0.97;
  for (let offset = 0, uv = 0; offset < positions.length; offset += 3, uv += 2) {
    for (let axis = 0; axis < 3; axis++) {
      const value = matrix[axis] * positions[offset] + matrix[4 + axis] * positions[offset + 1] + matrix[8 + axis] * positions[offset + 2] + matrix[12 + axis];
      out[offset + axis] = tag === 'fire' || tag === 'smoke' ? (environment.explosionCenter?.[axis] ?? 0) * (1 - expansion) + expansion * value : value;
    }
    if (wind) wind(out, offset, positions, uvs?.[uv] ?? missingUv, uvs?.[uv + 1] ?? missingUv, tag === 'grass');
    if (tag === 'water') out[offset + 1] += Math.sin(out[offset] * 1.4 + first) * 0.025 + Math.sin(out[offset + 2] * 1.8 - second) * 0.02;
  }
  return out;
}

function runsOf(ranks, remaining, count) {
  if (typeof ranks === 'number') return [{ rank: ranks, start: 0, count }];
  const runs = [];
  for (let start = 0; start < ranks.length;) {
    let end = start + 1;
    while (end < ranks.length && ranks[end] === ranks[start]) end++;
    if (runs.length === remaining) return null;
    runs.push({ rank: ranks[start], start: start * 3, count: (end - start) * 3 });
    start = end;
  }
  return runs;
}

export function drawRuns(renderer, batch, selection, ranges) {
  if (selection && !selection.isEverything) return renderer.drawSelectedLevels(batch, selection, batch, ranges);
  renderer.backend.bindVertexArray(batch.vertexArray);
  renderer.drawFlushRanges(batch, ranges, batch.instanceCount);
}

// Instances of a blade may touch different surfaces. Reuse the renderer's selected-instance buffer, keeping
// the original object number for picking. A blended draw already has its own back-to-front instance order.
export function splitInstances(renderer, batch, selection, ranges, base) {
  const crowdBase = batch.crowd && renderer.flushProgram ? renderer.context.getUniformLocation(renderer.program, 'crowdBase') : null;
  const selected = selection && !selection.isEverything;
  const levels = selected ? selection.counts.length : 1;
  for (let level = 0; level < levels; level++) {
    const count = selected ? selection.counts[level] : batch.instanceCount;
    if (!count) continue;
    if (level > 0) {
      const counts = new Uint32Array(level + 1);
      counts[level] = count;
      renderer.drawSelectedLevels(batch, { counts, indices: selection.indices });
      continue;
    }
    const order = renderer.translucentOrder;
    const source = slot => batch.blendStart === undefined
      ? (selected ? selection.indices[0][slot] : slot)
      : order.instances[order.order[batch.blendStart + slot]];
    for (let slot = 0; slot < count;) {
      const index = source(slot++);
      const indices = [index];
      // Untouched neighbours can still use instancing. Object ID passes draw the full, unsorted list.
      if (!ranges[index] && !crowdBase) {
        while (slot < count && !ranges[source(slot)]) indices.push(source(slot++));
      }
      if (crowdBase) renderer.context.uniform1i(crowdBase, index);
      if (renderer.renderingPass) renderer.backend.uniform1f(renderer.uniforms.renderPassObjectBase, base + index);
      renderer.drawSelectedLevels(batch, { counts: [indices.length], indices: [indices] }, batch, ranges[index] ?? batch.flushOrder?.ranges);
    }
  }
  if (crowdBase) renderer.context.uniform1i(crowdBase, 0);
  if (renderer.renderingPass) renderer.backend.uniform1f(renderer.uniforms.renderPassObjectBase, base);
}

function frameDraws(renderer, ranks, leftovers) {
  const draws = new Map();
  let remaining = MAX_FRAME_DRAWS;
  let nextObject = 0;
  for (const batch of renderer.batches) {
    const base = nextObject;
    if (renderer.renderingPass && renderer.takesObjectIds(batch)) nextObject += batch.instanceCount;
    if (!batch.parts.some(part => ranks.has(part))) continue;
    const multiple = batch.parts.length > 1;
    const ranges = [];
    let available = remaining;
    let untouched = 0;
    for (const part of batch.parts) {
      const runs = ranks.has(part) ? runsOf(ranks.get(part), available, batch.indexCount) : undefined;
      if (runs === null) break;
      if (runs) available -= runs.length;
      else untouched++;
      if (available < 0) break;
      ranges.push(runs);
    }
    // Each changed instance can split one plain run. A sorted blend can also interleave with other batches.
    const groups = batch.alphaMode === 'blend' ? untouched : Math.min(untouched, ranges.length - untouched + 1);
    available -= groups * (batch.flushOrder?.ranges.length ?? batch.levels?.[0]?.draws?.length ?? 1);
    if (available < 0 || ranges.length !== batch.parts.length) {
      leftovers.push({ reason: 'unchecked', part: batch.parts[0].name, triangles: batch.indexCount / 3 });
      continue;
    }
    remaining = available;
    if (renderer.waterModule) {
      draws.set(batch.parts, ranges);
      continue;
    }
    draws.set(batch.parts, multiple
      ? (draw, selection) => splitInstances(renderer, draw, selection, ranges, base)
      : (draw, selection) => drawRuns(renderer, draw, selection, ranges[0]));
  }
  return draws;
}

// A stack of identical opaque meshes shares every displaced vertex and every triangle. Even a sea
// past the search budget takes one draw per copy. There can still be overlaps inside the source mesh.
function denseStack(parts, dynamic) {
  const first = parts[0];
  if (parts.length < 2 || parts.length > MAXIMUM_FLUSH_RANK + 1 || !dynamic(first)) return false;
  if ((first.geometry?.indices?.length ?? 0) * parts.length <= POSE_BUDGET.triangleBudget * 3) return false;
  return parts.every(part => part.geometry === first.geometry && !flushOrderOf(part) &&
    part.visibility?.visible !== false && part.visible !== false && !part.skin && !part.morph &&
    !part.crowd && !part.assembly && !part.lods && depthLayerOf(part) === depthLayerOf(first) &&
    part.material?.tag === first.material?.tag && part.material?.windScale === first.material?.windScale &&
    !part.material?.transmission && (part.material?.alphaMode ?? 'opaque') === 'opaque' &&
    part.matrix.every((value, index) => value === first.matrix[index]));
}

function atFrame(renderer, frame, environment, dynamic, report, measure) {
  if (renderer.benchmark) return null;
  if (denseStack(renderer.sceneParts, dynamic)) {
    const [first, ...copies] = renderer.sceneParts;
    const notes = [{ reason: 'unchecked', part: first.name, triangles: first.geometry.indices.length / 3 }];
    const draws = frameDraws(renderer, new Map(copies.map((part, index) => [part, index + 1])), notes);
    report(notes);
    return draws;
  }
  const pose = { moving: new Set(), base: new Map(), originals: new Map(), selection: new Map(), frameRanks: new Map() };
  const views = new Map();
  const leftovers = [];
  let vertices = POSE_BUDGET.triangleBudget * 3;
  for (const part of renderer.sceneParts) {
    if (part.visibility?.visible === false || part.visible === false || !part.geometry?.indices?.length) continue;
    const order = flushOrderOf(part);
    if (order && !order.ranges.length) continue;
    const geometry = order?.geometry ?? part.geometry;
    const view = { name: part.name, material: part.material, matrix: part.matrix, geometry, depthLayer: part.depthLayer, decal: part.decal };
    const deformed = part.crowd || part.skin || part.morph;
    if (dynamic(part) || deformed) {
      const shader = DEFORMING_TAGS.has(part.material?.tag);
      const count = geometry.positions.length / 3;
      const fits = !(shader || deformed) || count <= vertices;
      let posed;
      if (fits && part.crowd) posed = sampleCrowd(part, frame);
      else if (fits && deformed && !shader) posed = measure?.(part);
      if (!fits || (part.assembly && !part.crowd) || (deformed && !posed)) {
        leftovers.push({ reason: 'unchecked', part: part.name, triangles: geometry.indices.length / 3 });
        continue;
      }
      if (shader || posed) {
        vertices -= count;
        const positions = posed ?? framePositions(part, frame, renderer.windHeading ?? 0, environment);
        view.geometry = { positions, indices: geometry.indices };
        view.matrix = IDENTITY;
        view.material = { doubleSided: part.material?.doubleSided, alphaMode: part.material?.alphaMode };
      }
      // A seek rewrites the same buffers. Never reuse their block bounds from a previous frame.
      if (!shader && !posed && isLiveGeometry(geometry)) view.geometry = { positions: geometry.positions, indices: geometry.indices };
      if (dynamic(part)) pose.moving.add(view);
    } else if (isDeformingPart(part)) continue;
    if (order) {
      view.geometry = { ...view.geometry, indices: order.indices };
      pose.base.set(view, drawnRanks(order, true));
    }
    views.set(part, view);
  }
  if (!pose.moving.size) {
    report(leftovers);
    return null;
  }
  const envelope = combinedBounds(pose.moving);
  for (const [part, view] of views) {
    if (!pose.moving.has(view) && !nearBox(worldBounds(view), envelope)) views.delete(part);
  }
  for (const note of selectContacts(views, pose, envelope)) leftovers.push(note);
  const result = drainSteps(resolveFlushSteps([...views.values()], POSE_BUDGET, pose));
  for (const note of result.leftovers) leftovers.push(note);
  const ranks = new Map();
  for (const [part, view] of views) {
    const values = pose.frameRanks.get(view);
    const base = pose.base.get(view);
    if (values && (!base || values.some((rank, index) => rank !== base[index]))) ranks.set(part, values);
  }
  const draws = ranks.size ? frameDraws(renderer, ranks, leftovers) : null;
  report(leftovers);
  return draws;
}

export function registerFrameFlush(parts, seaNodes, report = () => {}, measure) {
  const dynamic = part => isLiveGeometry(part.geometry) || seaNodes.has(part.name) || DEFORMING_TAGS.has(part.material?.tag) || part.crowd;
  if (!seaNodes || !parts.some(dynamic)) frameFlushes.delete(parts);
  else frameFlushes.set(parts, (renderer, frame, environment) => atFrame(renderer, frame, environment, dynamic, report, measure));
}

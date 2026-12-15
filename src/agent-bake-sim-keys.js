import { mat3, quat } from 'gl-matrix';
import { invalidField } from './field-error.js';
import { registerSimKeyBaker } from './agent-operators.js';
import { AGENT_SCENE_DEFAULT_LIMITS } from './agent-scene-capabilities.js';
import { generateOperationGeometry } from './agent-scene-geometry.js';
import { bakeAgentCloth } from './agent-cloth.js';
import { bakeAgentPhysics, physicsBakeKey, physicsEngineLoaded } from './agent-physics.js';
import { compileAgentMotion, oceanTimeGeometry } from './agent-motion.js';
import { emitterBakeSetup, normalizeAgentParticles } from './agent-particles.js';
import { applyParticleInfluence, particleChildren } from './particle-children.js';
import { particleOrientationMatrix, particleStateAt } from './particles.js';
import { BAKE_KEY_LIMITS, bakeInstancesToKeys, bakePointsToKeys } from './bake-sim-keys.js';
import { MAX_KEYS_PER_TRACK } from './motion-validation.js';
import { MAX_STORED_MORPH_TARGETS } from './shader-registry.js';

// The bake-sim-keys scene operator (#3881): samples a live cloth/soft-body sheet into mesh bakedMorphs + morph tracks,
// or an emitter particle system into <node>-p<i> nodes + translation/rotation/scale/visible tracks, then drops the live source.

const MAX_TRACKS = 128;
const MAX_TOTAL_KEYFRAMES = 2048;
const MAX_DURATION = 30;
const MIN_SCALE = 1e-4;
const MAX_ID_LENGTH = 48;
const MORPH_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

function roundTime(seconds) {
  return Math.round(seconds * 1e6) / 1e6;
}

function checkedRangeNumber(value, field, minimum, maximum, hint) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < minimum || value > maximum) {
    throw invalidField(`bake-sim-keys.${field}`, value, hint);
  }
  return value;
}

function uniqueId(taken, wanted, maxLength = MAX_ID_LENGTH) {
  const base = wanted.slice(0, maxLength);
  if (!taken.has(base)) return base;
  const stem = wanted.slice(0, maxLength - 6);
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${stem}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function collectMorphNames(recipe) {
  const names = new Set(recipe.morphTargets ?? []);
  for (const geometry of recipe.geometries ?? []) {
    if (geometry.grow?.name) names.add(geometry.grow.name);
    for (const key of geometry.shapeKeys ?? []) names.add(key.name);
    for (const morph of geometry.bakedMorphs ?? []) names.add(morph.name);
  }
  return names;
}

function uniqueMorphPrefix(recipe, nodeId) {
  const taken = collectMorphNames(recipe);
  const sanitized = nodeId.replace(/[^A-Za-z0-9._-]/g, '-');
  const startChar = /^[A-Za-z0-9]/.test(sanitized) ? sanitized : `m${sanitized}`;
  const stem = startChar.slice(0, 32);
  const collides = prefix => [...taken].some(name => name === `${prefix}.start` || name.startsWith(`${prefix}.morph`));
  if (MORPH_NAME_PATTERN.test(stem) && !collides(stem)) return stem;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${stem.slice(0, 26)}-${suffix}`;
    if (!collides(candidate)) return candidate;
  }
}

function buildSampleSchedule(start, end, framesPerSecond) {
  const span = end - start;
  if (span < 1 / BAKE_KEY_LIMITS.framesPerSecond) {
    throw invalidField('bake-sim-keys.end', end, `a time at least ${start + 1 / BAKE_KEY_LIMITS.framesPerSecond} (at least 0.001 s after start ${start})`);
  }
  const stepCount = Math.max(1, Math.round(span * framesPerSecond));
  const frameCount = stepCount + 1;
  if (frameCount > BAKE_KEY_LIMITS.frames) {
    throw new RangeError(`bake-sim-keys needs ${frameCount} frames, exceeding the ${BAKE_KEY_LIMITS.frames} frame limit. Shorten [start, end] or lower framesPerSecond.`);
  }
  const effectiveFps = stepCount / span;
  if (effectiveFps > BAKE_KEY_LIMITS.framesPerSecond) {
    throw new RangeError(`bake-sim-keys framesPerSecond (${effectiveFps}) exceeds ${BAKE_KEY_LIMITS.framesPerSecond}.`);
  }
  const times = Array.from({ length: frameCount }, (_, index) => (index === stepCount ? end : roundTime(start + (index * span) / stepCount)));
  return { times, effectiveFps };
}

function parseCommonFields(fields, defaultEnd) {
  const start = fields.start === undefined ? 0 : checkedRangeNumber(fields.start, 'start', 0, MAX_DURATION, `a time from 0 to ${MAX_DURATION}`);
  const end = fields.end === undefined
    ? roundTime(defaultEnd)
    : roundTime(checkedRangeNumber(fields.end, 'end', 0, MAX_DURATION, `a time after start (${start}) up to ${MAX_DURATION}`));
  if (end <= start) {
    throw invalidField('bake-sim-keys.end', end, `a time after start ${start}, up to ${MAX_DURATION}`);
  }
  const framesPerSecond = fields.framesPerSecond === undefined
    ? 30
    : checkedRangeNumber(fields.framesPerSecond, 'framesPerSecond', 0.001, BAKE_KEY_LIMITS.framesPerSecond, `a rate above 0 and at most ${BAKE_KEY_LIMITS.framesPerSecond}, such as 30`);
  const tolerance = fields.tolerance === undefined
    ? 0
    : checkedRangeNumber(fields.tolerance, 'tolerance', 0, 1000, 'a finite number of 0 or more, such as 0.005');
  const angleTolerance = fields.angleTolerance === undefined
    ? tolerance
    : checkedRangeNumber(fields.angleTolerance, 'angleTolerance', 0, Math.PI * 2, 'a finite angle in radians of 0 or more, such as 0.01');
  return { start, end, framesPerSecond, tolerance, angleTolerance, ...buildSampleSchedule(start, end, framesPerSecond) };
}

function checkTrackAndKeyframeBudget(recipe, addedTracks, contextLabel) {
  const existingTracks = recipe.motion?.tracks ?? [];
  const totalTracks = existingTracks.length + addedTracks.length;
  if (totalTracks > MAX_TRACKS) {
    throw new RangeError(`bake-sim-keys ${contextLabel} produces ${addedTracks.length} tracks (${totalTracks} total), exceeding the ${MAX_TRACKS} scene track limit. Raise tolerance or shorten the [start, end] range.`);
  }
  for (const track of addedTracks) {
    if (track.keyframes.length > MAX_KEYS_PER_TRACK) {
      throw new RangeError(`bake-sim-keys ${contextLabel} track ${track.id}.${track.property} has ${track.keyframes.length} keyframes, exceeding the ${MAX_KEYS_PER_TRACK} keyframe limit per track. Raise tolerance or lower framesPerSecond.`);
    }
  }
  const existingKeys = existingTracks.reduce((sum, track) => sum + (track.keyframes?.length ?? 0), 0);
  const addedKeys = addedTracks.reduce((sum, track) => sum + track.keyframes.length, 0);
  if (existingKeys + addedKeys > MAX_TOTAL_KEYFRAMES) {
    throw new RangeError(`bake-sim-keys ${contextLabel} produces ${addedKeys} keyframes (${existingKeys + addedKeys} total), exceeding the ${MAX_TOTAL_KEYFRAMES} total keyframe limit. Raise tolerance or shorten the [start, end] range.`);
  }
  return addedKeys;
}

function generateAllGeometries(recipe, limits) {
  const geometries = new Map();
  for (const geometry of recipe.geometries ?? []) {
    geometries.set(geometry.id, generateOperationGeometry(recipe, geometry.id, limits));
  }
  return geometries;
}

function unshareAndConvertSheetGeometry(draft, sheetNode) {
  const original = draft.geometries.find(entry => entry.id === sheetNode.geometry);
  const shared = draft.nodes.some(node => node !== sheetNode && node.geometry === original.id);
  const takenIds = new Set(draft.geometries.map(entry => entry.id));
  if (original.type === 'mesh') {
    if (!shared) return original;
    const copy = structuredClone(original);
    copy.id = uniqueId(takenIds, `${original.id}-${sheetNode.id}`);
    draft.geometries.push(copy);
    sheetNode.geometry = copy.id;
    return copy;
  }
  const { id, ...baseFields } = structuredClone(original);
  const meshDefinition = { id: shared ? uniqueId(takenIds, `${id}-${sheetNode.id}`) : id, type: 'mesh', base: baseFields };
  if (shared) {
    draft.geometries.push(meshDefinition);
    sheetNode.geometry = meshDefinition.id;
  } else {
    draft.geometries[draft.geometries.indexOf(original)] = meshDefinition;
  }
  return meshDefinition;
}

function shiftMorphTracks(tracks, start, end) {
  return tracks.map(track => ({
    kind: 'morph',
    id: track.target,
    property: 'weight',
    interpolation: 'LINEAR',
    keyframes: track.keyframes.map(keyframe => ({
      time: Math.min(end, roundTime(start + keyframe.time)),
      value: keyframe.value,
    })),
  }));
}

function bakeClothSheet(recipe, fields, limits) {
  const draft = structuredClone(recipe);
  const sheetIndex = draft.cloth.sheets.findIndex(sheet => sheet.node === fields.node);
  const sheetNode = draft.nodes.find(node => node.id === fields.node);
  const options = parseCommonFields(fields, draft.cloth.duration);
  const sheetGeometry = unshareAndConvertSheetGeometry(draft, sheetNode);
  const geometries = generateAllGeometries(draft, limits);
  const restPositions = geometries.get(sheetGeometry.id).positions;
  const motionSampler = draft.motion ? compileAgentMotion(draft.motion, draft, { normalized: false, geometries }) : null;
  const clothBake = bakeAgentCloth(draft.cloth, draft, geometries, motionSampler);
  const frames = options.times.map(time => {
    const sampled = clothBake.sample(time);
    return sampled ? Float32Array.from(sampled.get(fields.node).positions) : Float32Array.from(restPositions);
  });
  const morphPrefix = uniqueMorphPrefix(draft, fields.node);
  const baked = bakePointsToKeys(frames, { framesPerSecond: options.effectiveFps, tolerance: options.tolerance, target: morphPrefix });
  const newMorphs = [];
  const newTracks = [];
  if (options.start > 0) {
    const startName = `${morphPrefix}.start`;
    newMorphs.push({ name: startName, deltas: Array.from(frames[0], (value, index) => Math.fround(value - restPositions[index])) });
    newTracks.push({ kind: 'morph', id: startName, property: 'weight', interpolation: 'STEP', keyframes: [{ time: 0, value: 0 }, { time: options.start, value: 1 }] });
  }
  for (let index = 0; index < baked.morphTargets.length; index++) {
    newMorphs.push({ name: `${morphPrefix}.morph${index}`, deltas: Array.from(baked.morphTargets[index].positions) });
  }
  newTracks.push(...shiftMorphTracks(baked.tracks, options.start, options.end));
  const existingMorphCount = (sheetGeometry.shapeKeys?.length ?? 0) + (sheetGeometry.bakedMorphs?.length ?? 0);
  if (existingMorphCount + newMorphs.length > MAX_STORED_MORPH_TARGETS) {
    throw new RangeError(`bake-sim-keys needs ${existingMorphCount + newMorphs.length} morph targets on ${sheetGeometry.id}, exceeding the ${MAX_STORED_MORPH_TARGETS} morph target limit. Raise tolerance or shorten the range.`);
  }
  const addedKeys = checkTrackAndKeyframeBudget(draft, newTracks, `cloth sheet ${fields.node}`);
  sheetGeometry.bakedMorphs = [...(sheetGeometry.bakedMorphs ?? []), ...newMorphs];
  const motion = draft.motion
    ? { ...draft.motion, duration: Math.max(draft.motion.duration ?? 0, options.end, 0.1), tracks: [...(draft.motion.tracks ?? []), ...newTracks] }
    : { duration: Math.max(options.end, 0.1), loop: false, tracks: newTracks };
  draft.motion = motion;
  draft.cloth.sheets.splice(sheetIndex, 1);
  if (draft.cloth.sheets.length === 0) delete draft.cloth;
  Object.assign(recipe, draft);
  if (!draft.cloth) delete recipe.cloth;
  return { summary: `baked cloth sheet ${fields.node} to ${newMorphs.length} morph targets and ${newTracks.length} tracks (${addedKeys} keyframes)` };
}

function matrixToQuaternion(rowMajorMatrix) {
  const columnMajor = mat3.fromValues(
    rowMajorMatrix[0], rowMajorMatrix[3], rowMajorMatrix[6],
    rowMajorMatrix[1], rowMajorMatrix[4], rowMajorMatrix[7],
    rowMajorMatrix[2], rowMajorMatrix[5], rowMajorMatrix[8],
  );
  const rotation = quat.fromMat3(quat.create(), columnMajor);
  quat.normalize(rotation, rotation);
  return [rotation[0], rotation[1], rotation[2], rotation[3]];
}

function buildMotionFollow(recipe, geometries) {
  const motionSampler = recipe.motion ? compileAgentMotion(recipe.motion, recipe, { normalized: false, geometries }) : null;
  const physicsSampler = recipe.physics && physicsEngineLoaded() ? bakeAgentPhysics(recipe.physics, recipe, geometries) : null;
  const nodesById = new Map(recipe.nodes.map(node => [node.id, node]));
  return {
    motionSampler,
    matrixAt(nodeId, time) {
      const sampled = motionSampler?.sample(time) ?? null;
      const simulated = physicsSampler?.sample(Math.min(time, physicsSampler.duration)) ?? null;
      const chain = [];
      for (let cursor = nodesById.get(nodeId), depth = 0; cursor && depth < 256; cursor = nodesById.get(cursor.parent), depth++) {
        chain.push(cursor);
      }
      const world = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      for (let index = chain.length - 1; index >= 0; index--) {
        const node = chain[index];
        const body = simulated?.get(node.id);
        const patch = sampled?.nodes.get(node.id);
        const translation = body?.translation ?? patch?.translation ?? node.translation ?? [0, 0, 0];
        const rotation = body?.rotation ?? patch?.rotation ?? node.rotation ?? [0, 0, 0, 1];
        const scale = patch?.scale ?? node.scale ?? [1, 1, 1];
        const local = new Float64Array(16);
        const qx = rotation[0], qy = rotation[1], qz = rotation[2], qw = rotation[3];
        const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
        const xx = qx * x2, xy = qx * y2, xz = qx * z2;
        const yy = qy * y2, yz = qy * z2, zz = qz * z2;
        const wx = qw * x2, wy = qw * y2, wz = qw * z2;
        local[0] = (1 - (yy + zz)) * scale[0];
        local[1] = (xy + wz) * scale[0];
        local[2] = (xz - wy) * scale[0];
        local[4] = (xy - wz) * scale[1];
        local[5] = (1 - (xx + zz)) * scale[1];
        local[6] = (yz + wx) * scale[1];
        local[8] = (xz + wy) * scale[2];
        local[9] = (yz - wx) * scale[2];
        local[10] = (1 - (xx + yy)) * scale[2];
        local[12] = translation[0];
        local[13] = translation[1];
        local[14] = translation[2];
        local[15] = 1;
        const next = new Float64Array(16);
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 4; col++) {
            next[col * 4 + row] = world[row] * local[col * 4] + world[4 + row] * local[col * 4 + 1] + world[8 + row] * local[col * 4 + 2] + world[12 + row] * local[col * 4 + 3];
          }
        }
        world.set(next);
      }
      return world;
    },
  };
}

function visibleTrack(nodeId, times, flags) {
  const keyframes = [{ time: times[0], value: flags[0] }];
  for (let index = 1; index < times.length; index++) {
    if (flags[index] !== flags[index - 1]) {
      keyframes.push({ time: times[index], value: flags[index] });
    }
  }
  return { kind: 'node', id: nodeId, property: 'visible', interpolation: 'STEP', keyframes };
}

function ensureTemplateGeometryId(draft, templateNode, system) {
  const definition = draft.geometries.find(entry => entry.id === templateNode.geometry);
  const isDefaultPlane = (definition?.type === 'plane' || definition?.type === 'grid') && definition.segments === undefined;
  if (!system.preset || !isDefaultPlane) return templateNode.geometry;
  const takenIds = new Set(draft.geometries.map(entry => entry.id));
  const quadId = uniqueId(takenIds, `${templateNode.geometry}-quad`);
  draft.geometries.push({ id: quadId, type: 'grid', segments: 1 });
  return quadId;
}

function nodeReferencedOutsideSystem(draft, nodeId, systemIndex) {
  if (draft.nodes.some(node => node.parent === nodeId)) return true;
  if (draft.environment?.lines?.nodes?.[nodeId] !== undefined) return true;
  if (draft.cloth && ([...draft.cloth.sheets, ...(draft.cloth.colliders ?? [])].some(entry => entry.node === nodeId))) return true;
  if ((draft.motion?.tracks ?? []).some(track => track.kind === 'node' && track.id === nodeId)) return true;
  if ((draft.physics?.bodies ?? []).some(body => body.node === nodeId)) return true;
  return draft.particles.systems.some((other, index) => index !== systemIndex && (
    other.node === nodeId || other.surface === nodeId || other.follow === nodeId ||
    other.from?.node === nodeId || other.to?.node === nodeId ||
    other.emitter?.mesh === nodeId || other.emitter?.follow === nodeId ||
    other.instances?.includes(nodeId) || other.colliders?.includes(nodeId)
  ));
}

function sampleParticleEmitterFrames(setup, normSystem, draft, motionSampler, times) {
  const { launches, systemForces } = setup;
  const parentCount = launches.count;
  const childCount = normSystem.children?.count ?? 0;
  const particleCount = parentCount * (1 + childCount);
  const frames = [];
  const visibleSeries = Array.from({ length: particleCount }, () => new Uint8Array(times.length));
  const state = { position: [0, 0, 0], scale: 0, angle: 0, fraction: 0 };
  const rotMatrix = new Float64Array(9);
  const spinMatrix = new Float64Array(9);
  for (let frameIndex = 0; frameIndex < times.length; frameIndex++) {
    const time = times[frameIndex];
    const camera = launches.billboard ? (motionSampler?.sample(time)?.camera ?? draft.camera) : undefined;
    const frame = Array.from({ length: particleCount }, () => ({
      translation: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [MIN_SCALE, MIN_SCALE, MIN_SCALE],
    }));
    const aliveIndices = [];
    const alivePositions = [];
    const aliveVelocities = [];
    const aliveSizes = [];
    const aliveAges = [];
    const aliveQuats = new Array(parentCount);
    const aliveAngles = new Float64Array(parentCount);
    for (let parent = 0; parent < parentCount; parent++) {
      particleStateAt(launches, parent, systemForces, normSystem.scale, time, state);
      const pos = [state.position[0], state.position[1], state.position[2]];
      frame[parent].translation = pos;
      const transformed = particleOrientationMatrix(launches, parent, state, camera, rotMatrix, spinMatrix);
      const rotation = transformed ? matrixToQuaternion(rotMatrix) : [0, 0, 0, 1];
      aliveQuats[parent] = rotation;
      aliveAngles[parent] = state.angle;
      if (state.scale > 0) {
        const size = Math.max(MIN_SCALE, state.scale);
        frame[parent].rotation = rotation;
        frame[parent].scale = [size, size, size];
        visibleSeries[parent][frameIndex] = 1;
        aliveIndices.push(parent);
        alivePositions.push(pos[0], pos[1], pos[2]);
        aliveVelocities.push(launches.velocity[parent * 3], launches.velocity[parent * 3 + 1], launches.velocity[parent * 3 + 2]);
        aliveSizes.push(size);
        aliveAges.push(state.fraction);
      } else {
        for (let child = 0; child < childCount; child++) {
          frame[parentCount + parent * childCount + child].translation = pos;
        }
      }
    }
    if ((normSystem.influence || normSystem.children) && aliveIndices.length > 0) {
      let parents = {
        count: aliveIndices.length,
        id: Uint32Array.from(aliveIndices),
        position: Float64Array.from(alivePositions),
        velocity: Float64Array.from(aliveVelocities),
        size: Float64Array.from(aliveSizes),
        age: Float64Array.from(aliveAges),
      };
      let keptIndices = aliveIndices;
      if (normSystem.influence) {
        const dropped = new Set(aliveIndices);
        parents = applyParticleInfluence(parents, normSystem.influence);
        keptIndices = Array.from(parents.source, slot => aliveIndices[slot]);
        for (let slot = 0; slot < keptIndices.length; slot++) {
          const parent = keptIndices[slot];
          dropped.delete(parent);
          const size = Math.max(MIN_SCALE, parents.size[slot]);
          frame[parent].scale = [size, size, size];
        }
        for (const parent of dropped) {
          frame[parent].scale = [MIN_SCALE, MIN_SCALE, MIN_SCALE];
          frame[parent].rotation = [0, 0, 0, 1];
          visibleSeries[parent][frameIndex] = 0;
          for (let child = 0; child < childCount; child++) {
            frame[parentCount + parent * childCount + child].translation = frame[parent].translation;
          }
        }
      }
      if (normSystem.children && parents.count > 0) {
        const childOptions = normSystem.children.mode === 'interpolated' && parents.count < 2
          ? { ...normSystem.children, mode: 'simple' }
          : normSystem.children;
        const children = particleChildren(parents, childOptions);
        for (let slot = 0; slot < parents.count; slot++) {
          const parent = keptIndices[slot];
          for (let child = 0; child < childCount; child++) {
            const childIndex = slot * childCount + child;
            const targetSlot = parentCount + parent * childCount + child;
            const childPos = [
              children.position[childIndex * 3],
              children.position[childIndex * 3 + 1],
              children.position[childIndex * 3 + 2],
            ];
            let childRot = aliveQuats[parent];
            if (launches.billboard) {
              particleOrientationMatrix(launches, parent, { position: childPos, angle: aliveAngles[parent] }, camera, rotMatrix, spinMatrix);
              childRot = matrixToQuaternion(rotMatrix);
            }
            const childSize = Math.max(MIN_SCALE, children.size[childIndex]);
            frame[targetSlot] = { translation: childPos, rotation: childRot, scale: [childSize, childSize, childSize] };
            visibleSeries[targetSlot][frameIndex] = 1;
          }
        }
      }
    }
    frames.push(frame);
  }
  return { frames, visibleSeries, particleCount, parentCount, childCount };
}

function bakeParticleEmitter(recipe, fields, limits) {
  const draft = structuredClone(recipe);
  const systemIndex = draft.particles.systems.findIndex(system => system.node === fields.node);
  const normalizedParticles = normalizeAgentParticles(draft.particles, draft);
  const normSystem = normalizedParticles.systems[systemIndex];
  const particleCount = normSystem.count * (1 + (normSystem.children?.count ?? 0));
  const existingTracks = draft.motion?.tracks ?? [];
  const remainingTracks = MAX_TRACKS - existingTracks.length;
  if (particleCount * 4 > remainingTracks) {
    const maxParticles = Math.floor(remainingTracks / 4);
    throw new RangeError(`bake-sim-keys needs ${particleCount * 4} tracks (${particleCount} particles x 4 tracks each), exceeding the remaining ${remainingTracks} of ${MAX_TRACKS} scene motion tracks. Lower particle count (with children) to ${maxParticles} or fewer.`);
  }
  const takenNodeIds = new Set(draft.nodes.map(node => node.id));
  const particleIds = Array.from({ length: particleCount }, (_, index) => `${fields.node}-p${index}`);
  const clash = particleIds.find(id => takenNodeIds.has(id));
  if (clash) {
    throw invalidField('bake-sim-keys.node', fields.node, `a node whose particle IDs are free; ${clash} already exists`);
  }
  const geometries = generateAllGeometries(draft, limits);
  const follow = buildMotionFollow(draft, geometries);
  const forces = { gravity: normalizedParticles.gravity ?? [0, -9.81, 0], wind: normalizedParticles.wind ?? [0, 0, 0], fields: normalizedParticles.fields ?? [] };
  const sea = {
    oceanTimeAt: (geometryId, time) => follow.motionSampler?.sample(time)?.geometries?.get(geometryId)?.oceanTime ?? null,
    geometryAt: (geometryId, oceanTime) => oceanTimeGeometry(draft, geometryId, oceanTime, undefined, (definition, stack) => generateOperationGeometry({ ...draft, geometries: draft.geometries.map(entry => (entry.id === definition.id ? { ...definition, stack } : entry)) }, definition.id, limits)),
  };
  const setup = emitterBakeSetup(normSystem, systemIndex, draft, geometries, forces, sea, follow);
  const defaultEnd = Math.min(MAX_DURATION, Math.max(0.1, setup.endsAt, draft.motion?.duration ?? 0));
  const options = parseCommonFields(fields, defaultEnd);
  const sampled = sampleParticleEmitterFrames(setup, normSystem, draft, follow.motionSampler, options.times);
  const baked = bakeInstancesToKeys(sampled.frames, {
    framesPerSecond: options.effectiveFps,
    tolerance: options.tolerance,
    angleTolerance: options.angleTolerance,
    target: fields.node,
  });
  const motionTracks = baked.tracks.map(track => {
    const instanceIndex = Number(track.target.slice(fields.node.length + 1));
    return {
      kind: 'node',
      id: particleIds[instanceIndex],
      property: track.property,
      interpolation: track.interpolation,
      keyframes: track.keyframes.map(keyframe => ({
        time: Math.min(options.end, roundTime(options.start + keyframe.time)),
        value: keyframe.value,
      })),
    };
  });
  for (let index = 0; index < particleCount; index++) {
    motionTracks.push(visibleTrack(particleIds[index], options.times, sampled.visibleSeries[index]));
  }
  const addedKeys = checkTrackAndKeyframeBudget(draft, motionTracks, `particle emitter ${fields.node}`);
  const nodesById = new Map(draft.nodes.map(node => [node.id, node]));
  const templateIds = normSystem.instances ?? [normSystem.node];
  const geometryByTemplate = new Map();
  for (const templateId of templateIds) {
    geometryByTemplate.set(templateId, ensureTemplateGeometryId(draft, nodesById.get(templateId), normSystem));
  }
  const particleNodes = particleIds.map((id, slot) => {
    const parent = slot < sampled.parentCount ? slot : Math.floor((slot - sampled.parentCount) / sampled.childCount);
    const templateId = templateIds[setup.launches.instancePick ? setup.launches.instancePick[parent] : 0];
    const templateNode = nodesById.get(templateId);
    const frame0 = sampled.frames[0][slot];
    return {
      id,
      parent: null,
      geometry: geometryByTemplate.get(templateId),
      material: templateNode.material,
      translation: frame0.translation,
      rotation: frame0.rotation,
      scale: frame0.scale,
      ...(templateNode.castShadow !== undefined ? { castShadow: templateNode.castShadow } : {}),
      ...(templateNode.receiveShadow !== undefined ? { receiveShadow: templateNode.receiveShadow } : {}),
      ...(templateNode.collections ? { collections: [...templateNode.collections] } : {}),
    };
  });
  const systemPosition = draft.nodes.findIndex(node => node.id === fields.node);
  if (nodeReferencedOutsideSystem(draft, fields.node, systemIndex)) {
    draft.nodes[systemPosition].visible = false;
    draft.nodes.splice(systemPosition + 1, 0, ...particleNodes);
  } else {
    draft.nodes.splice(systemPosition, 1, ...particleNodes);
  }
  draft.particles.systems.splice(systemIndex, 1);
  if (draft.particles.systems.length === 0) delete draft.particles;
  const motion = draft.motion
    ? { ...draft.motion, duration: Math.max(draft.motion.duration ?? 0, options.end, 0.1), tracks: [...existingTracks, ...motionTracks] }
    : { duration: Math.max(options.end, 0.1), loop: false, tracks: motionTracks };
  draft.motion = motion;
  Object.assign(recipe, draft);
  if (!draft.particles) delete recipe.particles;
  return { summary: `baked particle emitter ${fields.node} to ${particleCount} nodes and ${motionTracks.length} tracks (${addedKeys} keyframes)` };
}

function resolveTarget(recipe, nodeId) {
  if (typeof nodeId !== 'string' || !nodeId) {
    throw invalidField('bake-sim-keys.node', nodeId, 'the ID of a cloth sheet or emitter particle node', TypeError);
  }
  const node = (recipe.nodes ?? []).find(entry => entry.id === nodeId);
  if (!node || node.assetPart) {
    throw invalidField('bake-sim-keys.node', nodeId, 'the ID of an existing node in the scene');
  }
  if (recipe.cloth?.sheets?.some(sheet => sheet.node === nodeId)) {
    return 'cloth';
  }
  const system = recipe.particles?.systems?.find(entry => entry.node === nodeId);
  if (system) {
    const type = system.type ?? 'emitter';
    if (type !== 'emitter') {
      throw invalidField('bake-sim-keys.node', nodeId, `an emitter particle system or cloth sheet (${type} systems cannot be baked to keys)`);
    }
    return 'emitter';
  }
  throw invalidField('bake-sim-keys.node', nodeId, 'a node in cloth.sheets or an emitter in particles.systems');
}

function runBakeSimKeys(recipe, fields, context) {
  const targetKind = resolveTarget(recipe, fields.node);
  const limits = context.history?.limits ?? AGENT_SCENE_DEFAULT_LIMITS;
  return targetKind === 'cloth'
    ? bakeClothSheet(recipe, fields, limits)
    : bakeParticleEmitter(recipe, fields, limits);
}

function reportBakeSimKeys(working, fields, after) {
  const wasCloth = Boolean(working.cloth?.sheets?.some(sheet => sheet.node === fields.node));
  working.geometries = structuredClone(after.geometries ?? []);
  working.nodes = structuredClone(after.nodes ?? []);
  if (after.motion) working.motion = structuredClone(after.motion);
  else delete working.motion;
  if (after.cloth) working.cloth = structuredClone(after.cloth);
  else delete working.cloth;
  if (after.particles) working.particles = structuredClone(after.particles);
  else delete working.particles;
  const trackCount = after.motion?.tracks?.length ?? 0;
  return {
    summary: wasCloth
      ? `baked cloth sheet ${fields.node} to morph targets and tracks (${trackCount} total tracks)`
      : `baked particle emitter ${fields.node} to keyframed nodes (${trackCount} total tracks)`,
  };
}

export { runBakeSimKeys, reportBakeSimKeys };

registerSimKeyBaker(runBakeSimKeys);

export const SIM_KEY_BAKE_OPERATORS = Object.freeze({
  'bake-sim-keys': {
    fields: ['node', 'start', 'end', 'framesPerSecond', 'tolerance', 'angleTolerance'],
    describe: 'bakes a cloth sheet (to mesh bakedMorphs + morph tracks) or an emitter particle system (to <node>-p<i> nodes + translation/rotation/scale/visible tracks) into keyframes and drops the live source',
    run: runBakeSimKeys,
    report: reportBakeSimKeys,
  },
});

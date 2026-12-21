import { assemblyOffset } from './assembly.js';
import { waveReader } from './flush-glass-work-gl.js';
import { crowdFeedback } from './flush-crowd-feedback.js';
import { cachedGlassTree } from './flush-glass-tree.js';
import { traceGlassShader } from './flush-glass-rays.js';
import { bindGlassMaps, mapGlass } from './flush-glass-maps.js';
import { depthLayerOf, frameFlushes, MAXIMUM_FLUSH_RANK, setFlushOrder } from './depth-layer.js';
import { worldPositionsOf } from './posed-bounds.js';
import { skinPositionsDualQuaternion } from './skinning-dual-quaternion.js';
import { drawRuns, framePositions, sampleCrowd, splitInstances } from './flush-frame.js';
import { contactRanks } from './flush-static.js';
import { capturePositions, layerShader, peelLayers, startDepthProgram } from './flush-peel.js';
import { DEFORMING_TAGS } from './flush-search.js';
import { isLiveGeometry } from './live-geometry.js';

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function withAssemblyOffset(positions, part, frame) {
  if (!part.assembly || !positions) return positions;
  const shift = assemblyOffset(part, frame.assemblyAmount ?? 0);
  if (shift[0] === 0 && shift[1] === 0 && shift[2] === 0) return positions;
  const shifted = Float32Array.from(positions);
  for (let offset = 0; offset < shifted.length; offset += 3) {
    shifted[offset] += shift[0];
    shifted[offset + 1] += shift[1];
    shifted[offset + 2] += shift[2];
  }
  return shifted;
}

function measuredViews(renderer, frame, environment, measure, accurate, notes) {
  let remaining = accurate ? 786432 : 49152;
  const views = [];
  for (const batch of renderer.batches) {
    if (batch.glass || batch.shadowOnly) continue;
    if (batch.pass && batch.pass !== 'opaque') continue;
    let captured;
    for (const [slot, part] of batch.parts.entries()) {
      const { geometry, material } = part;
      if (part.visibility?.visible === false || part.visible === false || !geometry.indices.length || material.depthTest === false) continue;
      const view = { name: part.name, geometry, material, matrix: part.matrix, depthLayer: depthLayerOf(part), source: part };
      const shader = DEFORMING_TAGS.has(material.tag);
      if (part.crowd || part.skin || part.morph || shader || part.assembly) {
        const count = geometry.positions.length / 3;
        let positions;
        if (count <= remaining || captured) {
          if (part.crowd) positions = withAssemblyOffset(batch.crowdPose ?? sampleCrowd(part, frame), part, frame);
          else if (!shader) {
            positions = !part.assembly ? measure?.(part) : null;
            if (!positions && (renderer.device || part.assembly)) {
              const dual = part.skin?.preserveVolume || part.skin?.mode === 2;
              positions = withAssemblyOffset(worldPositionsOf(part, dual ? skinPositionsDualQuaternion : undefined), part, frame);
            }
          } else if (!part.skin && !part.morph) positions = framePositions(part, frame, renderer.windHeading ?? 0, environment);
          if (positions) remaining -= count;
          else if (!renderer.device && (captured || count * batch.instanceCount <= remaining)) {
            if (!captured) {
              captured = capturePositions(renderer, batch);
              remaining -= count * batch.instanceCount;
            }
            positions = captured.subarray(slot * count * 3, (slot + 1) * count * 3);
          }
        }
        if (!positions) {
          notes.push({ part: part.name, reason: 'unchecked', triangles: geometry.indices.length / 3 });
          continue;
        }
        view.matrix = IDENTITY;
        view.geometry = { positions, indices: geometry.indices, uvs: geometry.uvs };
        view.material = { alphaMode: material.alphaMode, doubleSided: material.doubleSided };
      } else if (isLiveGeometry(geometry)) {
        view.geometry = { positions: geometry.positions, indices: geometry.indices, uvs: geometry.uvs };
      }
      views.push(view);
    }
  }
  return views;
}

// Only the current VAO borrows this index buffer. Restore the source before the next instance,
// shadow pass or live geometry update. Ranges in a transparent mesh stay in primitive order.
function indexed(indices, ranges) {
  return {
    draw(renderer, batch, count) {
      const gl = renderer.context;
      const original = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
      const buffer = gl.createBuffer();
      try {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STREAM_DRAW);
        renderer.drawFlushRanges(batch, ranges, count);
      } finally {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, original);
        gl.deleteBuffer(buffer);
      }
    },
  };
}

export function orderedRuns(values, indices, blended) {
  const groups = new Map();
  const ranges = [];
  let ordered = true;
  for (let i = 0; i < values.length; i++) {
    const rank = values[i];
    if (i && rank === values[i - 1]) ranges.at(-1).count += 3;
    else {
      if (groups.has(rank) && !blended) ordered = false;
      const range = { start: i * 3, count: 3, rank };
      ranges.push(range);
      if (!groups.has(rank)) groups.set(rank, []);
      groups.get(rank).push(range);
    }
  }
  if (ordered) return { indices, ranges };
  const sorted = new Uint32Array(indices.length);
  const merged = [];
  let offset = 0;
  for (const [rank, runs] of groups) {
    const start = offset;
    for (const run of runs) {
      sorted.set(indices.subarray(run.start, run.start + run.count), offset);
      offset += run.count;
    }
    merged.push({ start, count: offset - start, rank });
  }
  return { indices: sorted, ranges: merged };
}

function glassShader(source) {
  return layerShader(traceGlassShader(source));
}

function glassVolumeShader(source) {
  return layerShader(traceGlassShader(source, true));
}

function glassWorkShader(source) {
  return layerShader(waveReader(traceGlassShader(source, true)));
}

function commands(renderer, frame, ranked, accurate, incomplete, passMode, exactLayers) {
  const draws = new Map();
  const deep = [];
  const native = Boolean(renderer.device);
  let remaining = accurate ? 65536 : 512;
  let base = 0;
  // Reserve the final physical step for a film over an opaque stack. All logical ranks
  // above the opaque ceiling share one bias and are replayed front first under strict depth.
  const ceiling = MAXIMUM_FLUSH_RANK - 1;
  for (const batch of renderer.batches) {
    const first = base;
    if (renderer.renderingPass && renderer.takesObjectIds(batch)) base += batch.instanceCount;
    if (!batch.parts.some(part => ranked.has(part))) continue;
    const blend = batch.alphaMode === 'blend' || batch.alphaMode === 'add';
    const ranges = [];
    const overflow = [];
    let cost = 0;
    for (const [slot, part] of batch.parts.entries()) {
      const values = ranked.get(part);
      if (!values) {
        ranges.push(undefined);
        continue;
      }
      const original = part.geometry.indices;
      const plan = orderedRuns(values, original, native || blend);
      cost += plan.ranges.length;
      const normal = [];
      for (const range of plan.ranges) {
        if (!blend && range.rank >= ceiling) overflow.push({ batch, first, slot, range, indices: plan.indices, original });
        normal.push({ ...range, rank: Math.min(range.rank, blend ? MAXIMUM_FLUSH_RANK : ceiling) });
      }
      ranges.push(plan.indices === original ? normal : indexed(plan.indices, normal));
    }
    const untouched = ranges.filter(value => !value).length;
    cost += Math.min(untouched, blend || batch.crowd ? untouched : ranges.length - untouched + 1) + overflow.length;
    if (cost > remaining) {
      incomplete(batch.parts[0].name, batch.indexCount / 3);
      continue;
    }
    remaining -= cost;
    for (const entry of overflow) deep.push(entry);
    draws.set(batch.parts, native ? ranges : ranges.length > 1
      ? (draw, selection) => splitInstances(renderer, draw, selection, ranges, first)
      : (draw, selection) => drawRuns(renderer, draw, selection, ranges[0]));
  }
  const overflow = deep.some(entry => entry.range.rank > ceiling);
  if (native) {
    draws.fronts = overflow ? deep.sort((a, b) => b.range.rank - a.range.rank).map(({ batch, slot, range }) =>
      ({ ...batch, deepSlot: slot, instanceCount: 1, frameRanges: [[{ ...range, rank: ceiling }]] })) : [];
    return draws;
  }
  if (overflow) {
    const previous = renderer.frameDraws;
    try {
      for (const { batch, slot, first, range, indices, original } of deep.sort((a, b) => b.range.rank - a.range.rank)) {
        if (frame.reflectionTarget && batch.mapState[20]) continue;
        const run = [{ ...range, rank: ceiling }];
        const selected = { counts: [1], indices: [[slot]] };
        // A split pass starts gl_InstanceID at zero. Bind the selected material and motion
        // uniforms at slot zero too, while drawing the original instance and index buffers.
        const draw = passMode > 5 ? { ...batch, parts: [batch.parts[slot]] } : batch;
        renderer.frameDraws = new Map([[draw.parts, () => {
          if (renderer.renderingPass) renderer.backend.uniform1f(renderer.uniforms.renderPassObjectBase, first + slot);
          renderer.drawSelectedLevels(batch, selected, batch, indices === original ? run : indexed(indices, run));
        }]]);
        const crowdBase = batch.crowd ? renderer.context.getUniformLocation(renderer.program, 'crowdBase') : null;
        if (crowdBase) renderer.context.uniform1i(crowdBase, slot);
        if (passMode > 5) renderer.passSupport.drawBatch(draw, passMode, frame, first + slot);
        else renderer.drawAlphaBatch(draw, true);
        if (crowdBase) renderer.context.uniform1i(crowdBase, 0);
      }
    } finally {
      renderer.frameDraws = previous;
      renderer.applyDepthRank(0);
    }
  }
  draws.glassShader = glassShader;
  draws.bindGlassMaps = bindGlassMaps;
  draws.mapGlass = mapGlass;
  draws.peel = (batches, lights) => peelLayers(renderer, batches, lights, accurate || exactLayers, incomplete);
  return draws;
}

export function activateDepthMode(parts, mode, report = () => {}, measure, exactLayers = false) {
  const accurate = mode === 'accurate';
  const rayTree = cachedGlassTree(accurate);
  const ranks = contactRanks(accurate);
  for (const part of parts) setFlushOrder(part, null);
  function resolve(renderer, frame, environment, passMode) {
    if (renderer.benchmark) return null;
    const notes = [];
    const views = measuredViews(renderer, frame, environment, measure, accurate, notes);
    const ranked = ranks(views, notes);
    const result = { ranked: ranked.size, leftovers: notes };
    report(result);
    renderer.depthReport = result;
    function incomplete(part, triangles = 0) {
      notes.push({ reason: 'unchecked', part, triangles });
      if (accurate || (exactLayers && part.startsWith('transparent layer'))) throw new RangeError('Accurate depth could not finish ' + part + '. Reduce overlapping geometry or select realtime.');
    }
    const missing = notes.find(note => note.reason === 'unchecked' || note.reason === 'rank-overflow');
    if (accurate && missing) throw new RangeError('Accurate depth could not resolve ' + missing.part + '. Simplify the contact or select realtime.');
    const draws = commands(renderer, frame, ranked, accurate, incomplete, passMode, exactLayers);
    if (renderer.batches.some(batch => batch.parts.some(({ material }) => material.transmission > 0 && material.thickness > 0))) {
      const planes = renderer.clip?.values ?? renderer.clipPlaneValues;
      const count = renderer.clip?.count ?? renderer.clipPlaneCount ?? 0;
      const rays = views.slice();
      const seen = new Set(views.map(view => view.source));
      for (const batch of renderer.batches) {
        for (const source of batch.parts) {
          if (!(source.material.transmission > 0) || seen.has(source) || source.visible === false || source.visibility?.visible === false) continue;
          seen.add(source);
          const { geometry, matrix, skin, morph } = source;
          if (source.crowd) {
            const positions = withAssemblyOffset(batch.crowdPose ?? sampleCrowd(source, frame), source, frame);
            if (positions) rays.push({ source, matrix: IDENTITY, geometry: { ...geometry, positions } });
            else rays.push({ source, matrix, geometry: isLiveGeometry(geometry) ? { ...geometry } : geometry });
          } else if (skin || morph || source.assembly) {
            const positions = withAssemblyOffset(worldPositionsOf(source, skin?.preserveVolume || skin?.mode === 2 ? skinPositionsDualQuaternion : undefined), source, frame);
            rays.push({ source, matrix: IDENTITY, geometry: { ...geometry, positions } });
          } else rays.push({ source, matrix, geometry: isLiveGeometry(geometry) ? { ...geometry } : geometry });
        }
      }
      const mixed = renderer.batches.some(batch => !batch.shadowOnly && !batch.parts[0]?.material.transmission && batch.parts[0]?.material.depthTest !== false &&
        (batch.alphaMode === 'blend' || batch.alphaMode === 'add' || batch.pass === 'blend' || batch.pass === 'add'));
      draws.rayTree = rayTree(rays, incomplete, planes?.subarray(0, count * 4), !mixed);
      if (draws.rayTree[11]) {
        draws.glassShader = draws.rayTree.volumeInfo.queue ? glassWorkShader : glassVolumeShader;
        draws.rayTree.volumeInfo.eye = frame.eye;
      }
      draws.rayShells = new Map();
      for (const { source } of rays) {
        if (source.material.transmission > 0) draws.rayShells.set(source, draws.rayShells.size + 1);
      }
    }
    return draws;
  }
  resolve.exactLayers = exactLayers;
  resolve.mode = mode;
  resolve.program = startDepthProgram;
  resolve.crowdFeedback = crowdFeedback;
  frameFlushes.set(parts, resolve);
}

export function coplanarMode(mode, { exactLayers = false } = {}) {
  if (typeof exactLayers !== 'boolean') throw new TypeError('Pass a boolean for exactLayers.');
  if (mode !== 'realtime' && mode !== 'accurate') throw new TypeError("Pass 'realtime' or 'accurate' to coplanarMode.");
  return Object.assign(parts => activateDepthMode(parts, mode, undefined, undefined, exactLayers), { mode, exactLayers });
}

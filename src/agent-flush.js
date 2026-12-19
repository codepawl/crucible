import { hiddenNodeIds, nodesUnderTrack, shotHiddenNodeIds } from './agent-node-visibility.js';
import { clearFlushParts, resolveFlushParts, resolveFlushPartsSteps, startFlushParts } from './coplanar-overlap.js';
import { flushOrderOf, setFlushOrder } from './depth-layer.js';
import { resolveFlushSteps } from './flush-resolve.js';
import { isDeformingPart, worldBounds } from './flush-search.js';
import { drainSteps } from './flush-search-runner.js';
import { combinedBounds, drawnRanks, nearBox, POSE_BUDGET, selectContacts } from './flush-contacts.js';
import { activateDepthMode } from './flush-mode.js';
import { registerFrameFlush } from './flush-frame.js';
import { isLiveGeometry } from './live-geometry.js';
import { worldPositionsOf } from './posed-bounds.js';

export { coplanarOverlapDiagnostics, findCoplanarOverlaps, flushLeftoverDiagnostics } from './coplanar-overlap.js';

// A sea can replace parts at every seek (#2730). Keep the rest list apart so the next edit can always restore its ranks.
function createRankCache(sameParts) {
  let restList = null;
  let posedLists = [];
  const lists = () => restList ? [restList, ...posedLists] : posedLists;
  const find = parts => lists().find(list => sameParts(list.rankedParts, parts));
  return {
    find,
    clear() {
      for (const list of lists()) clearFlushParts(list.rankedParts);
      restList = null;
      posedLists = [];
    },
    rank(rankedParts, rest, searched, active) {
      let list = find(rankedParts);
      if (!list) {
        const resolved = searched ?? resolveFlushParts(rankedParts);
        list = { rankedParts, resolved, orders: rankedParts.map(flushOrderOf) };
        if (rest) restList = list;
        else posedLists = [list, ...posedLists].slice(0, 2);
      } else if (list !== active) {
        list.rankedParts.forEach((part, index) => setFlushOrder(part, list.orders[index]));
      }
      return list;
    },
  };
}

const plans = new WeakMap();

export function flushPlanFor(recipe, moduleFor) {
  if (!plans.has(recipe)) {
    const hidden = recipe.collections && moduleFor('collections').hiddenCollectionIds(recipe.collections);
    const seas = recipe.motion ? moduleFor('motion').oceanTrackNodeIds(recipe) : [];
    plans.set(recipe, createFlushPlan(recipe, hidden, seas, moduleFor));
  }
  return plans.get(recipe);
}

// A visibility key or a shot can uncover a face just as a transform can. Neither may cut the rest pose (#4378).
function createFlushPlan(recipe, hiddenCollections, seaNodes, moduleFor) {
  const shotNodes = new Set(recipe.timeline?.shots?.flatMap(shot => shot.stageOverride?.hiddenNodes ?? []));
  const moving = shotHiddenNodeIds(recipe, shotNodes);
  for (const property of ['translation', 'rotation', 'scale', 'visible']) {
    for (const id of nodesUnderTrack(recipe, property)) moving.add(id);
  }
  // A live sea changes its index buffer in place. The renderer ranks its current triangles after the upload (#2730).
  const skipped = new Set(seaNodes);
  for (const system of recipe.particles?.systems ?? []) moving.add(system.node);
  for (const node of recipe.nodes) if (node.billboard) moving.add(node.id);
  const prefixes = recipe.nodes.filter(node => node.clutter || node.grass).map(node => node.id + '/');
  const eligible = part => !skipped.has(part.name) && !prefixes.some(prefix => part.name.startsWith(prefix));
  const hidden = hiddenNodeIds(recipe, null, hiddenCollections);
  const staticParts = parts => {
    if (!hidden.size && !moving.size && !skipped.size && !prefixes.length && !parts.some(part => isLiveGeometry(part.geometry))) return parts;
    return parts.filter(part => eligible(part) && !isLiveGeometry(part.geometry) && !hidden.has(part.name) && !moving.has(part.name));
  };
  const rank = poseRanker(moving, eligible, moduleFor);
  return {
    staticParts,
    moving,
    // An edit can add a track to a previously cut part without changing its identity.
    clearExcluded(parts, rankedParts) {
      const retained = new Set(rankedParts);
      for (const part of parts) {
        if (!retained.has(part)) setFlushOrder(part, null);
      }
    },
    rankPose(parts, cache) {
      const result = moving.size || parts.some(part => part.skin || part.morph) ? rank(parts) : { parts, added: 0, leftovers: [] };
      const { ranked, leftovers } = cache.list.resolved;
      cache.ranked = ranked + result.added;
      const diagnostics = leftovers.concat(result.leftovers);
      cache.leftovers = diagnostics;
      registerFrameFlush(result.parts, skipped, extra => { cache.leftovers = diagnostics.concat(extra); }, part => measuredPositions(part, moduleFor));
      return result.parts;
    },
  };
}

function rankNearby(parts, moving, previous, posed, envelope) {
  const pose = { moving: new Set(), base: new Map(), originals: new Map(), selection: new Map() };
  const views = new Map();
  for (const part of parts) {
    const order = flushOrderOf(part);
    const view = posed.get(part) ?? { ...part, geometry: order?.geometry ?? part.geometry };
    if (posed.has(part)) pose.originals.set(view, part.geometry);
    // Translating one isolated rigid mesh cannot change which of its own faces overlap.
    if (parts.length === 1 && !posed.has(part)) {
      view.matrix = new Float32Array(part.matrix);
      view.matrix.fill(0, 12, 15);
    }
    if (moving.has(part)) pose.moving.add(view);
    if (order) pose.base.set(view, drawnRanks(order));
    views.set(part, view);
  }
  const skipped = selectContacts(views, pose, envelope);
  const { leftovers } = drainSteps(resolveFlushSteps([...views.values()], POSE_BUDGET, pose));
  leftovers.push(...skipped);
  const replacements = new Map();
  let added = 0;
  for (const [part, view] of views) {
    const order = flushOrderOf(view);
    const original = flushOrderOf(part);
    if (!order || order === original) continue;
    if (original && !order.triangleRanks.some((rank, index) => rank > pose.base.get(view)[index])) continue;
    // A renderer batches by order. Keep its part identity for as long as the ranks stay the same.
    const prior = previous?.get(part);
    const copy = prior && flushOrderOf(prior)?.triangleRanks === order.triangleRanks ? prior : Object.freeze({ ...part });
    if (copy !== prior) setFlushOrder(copy, original?.geometry ? { ...order, geometry: { ...view.geometry, indices: order.indices } } : order);
    replacements.set(part, copy);
    if (!original) added++;
  }
  return { replacements, added, leftovers };
}

// The GPU applies morphs before skinning. Measure that same surface in world space, but send only the
// index order back to the original mesh. A second skin transform on the measured positions would move it twice.
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function measuredPositions(part, moduleFor) {
  if (!(part.skin?.preserveVolume || part.skin?.mode === 2)) return worldPositionsOf(part);
  try {
    return worldPositionsOf(part, moduleFor('dualQuaternionSkinning').skinPositionsDualQuaternion);
  } catch (error) {
    // A joint with scale or shear has no rigid dual quaternion. Never rank its linear approximation.
    if (error instanceof RangeError && error.message.includes('not a rigid transform')) return null;
    throw error;
  }
}

function poseRanker(movingNodes, eligible, moduleFor) {
  let last;
  return parts => {
    const posed = new Map();
    const skipped = [];
    let remaining = POSE_BUDGET.triangleBudget * 3;
    const visible = parts.filter(part => {
      if (part.visibility?.visible === false || !eligible(part) || !part.geometry?.indices?.length) return false;
      if (isLiveGeometry(part.geometry)) return false;
      if (!isDeformingPart(part)) return true;
      if (!(part.skin || part.morph) || part.crowd || isDeformingPart({ geometry: {}, material: part.material })) return false;
      const vertices = part.geometry.positions.length / 3;
      const triangles = part.geometry.indices.length / 3;
      const fits = vertices <= remaining && triangles <= POSE_BUDGET.triangleBudget;
      if (fits) remaining -= vertices;
      const positions = fits ? measuredPositions(part, moduleFor) : null;
      if (!positions) {
        skipped.push({ reason: 'unchecked', part: part.name, triangles });
        return false;
      }
      const geometry = { positions, indices: part.geometry.indices };
      posed.set(part, { ...part, geometry, matrix: IDENTITY, skin: null, morph: null });
      return true;
    });
    const moving = new Set(visible.filter(part => movingNodes.has(part.name) || posed.has(part)));
    if (!moving.size) return { parts, added: 0, leftovers: skipped };
    // Compare values because a seek writes the next pose into the same matrices.
    const envelope = combinedBounds(moving, posed);
    const nearby = visible.filter(part => moving.has(part) || nearBox(worldBounds(part), envelope));
    const key = [...moving].map(part => (nearby.length === 1 ? part.matrix.subarray(0, 12) : part.matrix).join(',')).join('|');
    if (!posed.size && !skipped.length && last?.parts === parts && last.key === key && last.nearby.length === nearby.length && nearby.every((part, index) => last.nearby[index] === part)) return last.result;
    const { replacements, added, leftovers } = rankNearby(nearby, moving, last?.replacements, posed, envelope);
    leftovers.push(...skipped);
    let drawn = parts;
    if (replacements.size) {
      const next = parts.map(part => replacements.get(part) ?? part);
      drawn = last?.parts === parts && next.every((part, index) => last.result.parts[index] === part) ? last.result.parts : Object.freeze(next);
    }
    const result = { parts: drawn, added, leftovers };
    last = { parts, key, nearby, result, replacements };
    return result;
  };
}

// One scene owns the deferred search and the parts staged around it. Keep both out of plain still scenes.
export function createSceneFlush(moduleFor, options, deferInitialFlush, currentState, regroup) {
  let flushCache = null;
  function flushPlan(recipe) {
    return flushPlanFor(recipe, moduleFor);
  }

  function rankPose(recipe, parts) {
    return flushCache?.list ? flushPlan(recipe).rankPose(parts, flushCache) : parts;
  }

  function sameParts(first, second) {
    return first.length === second.length && first.every((part, index) => part === second[index]);
  }

  // Heavy scenes (>= DEFERRED_FLUSH_TRIANGLES) defer flush on edits (#2905) and initial build if `options.deferInitialFlush` (#2842).
  // Moving scenes (#2787) share one search across rest and posed parts (see joinPendingFlush).
  const DEFERRED_FLUSH_TRIANGLES = 100_000;
  let pendingFlush = null;
  const rankCache = createRankCache(sameParts);
  let stagedByParts = new WeakMap();

  function triangleCountOf(parts) {
    return parts.reduce((total, part) => total + (part.geometry?.indices?.length ?? 0) / 3, 0);
  }

  function cancelPendingFlush() {
    if (!pendingFlush) return;
    pendingFlush.runner.cancel();
    pendingFlush = null;
  }

  function shouldDeferFlush(rankedParts) {
    return (currentState() !== null || deferInitialFlush)
      && triangleCountOf(rankedParts) >= (options.deferFlushTriangles ?? DEFERRED_FLUSH_TRIANGLES)
      && !rankCache.find(rankedParts);
  }

  // A pose of a moving sea or of particles stages new parts around the same still parts, so every set of parts staged while the
  // search runs waits for it. At most the rest parts and the latest posed parts are kept, rest first, which is the order a cold
  // edit ranks them in.
  function joinPendingFlush(parts, rest) {
    const kept = pendingFlush.targets.filter(target => target.rest !== rest);
    pendingFlush.targets = [...kept, { parts, rest }].sort((first, second) => Number(second.rest) - Number(first.rest));
  }

  function rankAndStage(recipe, parts, rest, searched = null) {
    const rankedParts = flushPlan(recipe).staticParts(parts);
    const list = rankCache.rank(rankedParts, rest, searched, flushCache?.list);
    if (rankedParts.length !== parts.length) flushPlan(recipe).clearExcluded(parts, rankedParts);
    // Ranked parts batch apart, so the list they are staged in is a new one: the renderer then regroups, also when the
    // ranking is switched on or off for parts that did not change. The same parts, or their staged list, get it back.
    // The rest and posed parts of a moving sea share one ranking (#2730), so each keeps its own staged list.
    let staged = stagedByParts.get(parts);
    if (!staged) {
      staged = list.resolved.ranked ? Object.freeze([...parts]) : parts;
      stagedByParts.set(parts, staged);
      stagedByParts.set(staged, staged);
    }
    flushCache = { parts, staged, list, ...list.resolved };
    return staged;
  }

  // Finishes the deferred search now; it is the same search a cold build runs, so the result is byte for byte the same.
  function settleFlush() {
    if (!pendingFlush) return false;
    pendingFlush.runner.drain();
    return true;
  }

  // The drawn parts are swapped for the ranked list as a topology change.
  function finishFlush(pending, searched) {
    pendingFlush = null;
    const state = currentState();
    if (!state) return;
    let regrouped = false;
    for (const { parts, rest } of pending.targets) {
      const staged = rankAndStage(pending.recipe, parts, rest, searched);
      if (staged !== parts) {
        const drawnChanged = state.parts === parts;
        state.restParts = state.restParts === parts ? staged : state.restParts;
        state.stagedRests.clear();
        state.parts = drawnChanged ? staged : state.parts;
        regrouped = true;
      }
    }
    const posed = rankPose(state.recipe, state.parts);
    if (regrouped || posed !== state.parts) regroup();
    state.parts = posed;
  }

  function stageCoplanarOffsets(recipe, parts, { rest = false } = {}) {
    const state = currentState();
    const mode = recipe.environment.resolveCoplanar;
    if (mode === 'accurate' || mode === 'realtime') {
      cancelPendingFlush();
      if (flushCache?.mode !== mode) {
        rankCache.clear();
        stagedByParts = new WeakMap();
      }
      const cache = flushCache = { mode, ranked: 0, leftovers: [] };
      activateDepthMode(parts, mode, result => Object.assign(cache, result), part => measuredPositions(part, moduleFor));
      return parts;
    }
    if (flushCache?.mode) {
      registerFrameFlush(parts, null);
      flushCache = null;
    }
    if (mode === false) {
      registerFrameFlush(parts, null);
      cancelPendingFlush();
      rankCache.clear();
      stagedByParts = new WeakMap();
      flushCache = null;
      return parts;
    }
    const rankedParts = flushPlan(recipe).staticParts(parts);
    // A removed track leaves the old pose in a retained matrix until publishPose restores its base transform.
    if (rest && state?.recipe.motion && rankedParts.some(part => flushPlan(state.recipe).moving.has(part.name))) return parts;
    if (pendingFlush && sameParts(pendingFlush.rankedParts, rankedParts)) {
      if (!pendingFlush.targets.some(target => target.parts === parts)) joinPendingFlush(parts, rest);
      return parts;
    }
    const reused = flushCache?.parts === parts || flushCache?.staged === parts;
    if (!reused || !flushCache.list || !sameParts(flushCache.list.rankedParts, rankedParts)) {
      if (reused) stagedByParts = new WeakMap();
      cancelPendingFlush();
      if (shouldDeferFlush(rankedParts)) {
        flushCache = { parts, staged: parts, list: null, ranked: 0, leftovers: [] };
        const pending = { targets: [{ parts, rest }], rankedParts, recipe, runner: null };
        const onFailure = () => { pendingFlush = null; };
        pending.runner = startFlushParts(rankedParts, { onDone: searched => finishFlush(pending, searched), onFailure });
        pendingFlush = pending;
        return parts;
      }
      rankAndStage(recipe, parts, rest);
    }
    return flushCache.staged;
  }

  function* stageSettled(recipe, linked) {
    if (['accurate', 'realtime'].includes(recipe.environment.resolveCoplanar)) return;
    const rankedParts = flushPlan(recipe).staticParts(linked);
    if (!rankCache.find(rankedParts)) {
      rankAndStage(recipe, linked, true, yield* resolveFlushPartsSteps(rankedParts));
    }
  }

  return {
    get cache() { return flushCache; },
    get pending() { return pendingFlush !== null; },
    cancel: cancelPendingFlush,
    settle: settleFlush,
    stageSettled,
    stage(recipe, parts, settings) {
      const staged = stageCoplanarOffsets(recipe, parts, settings);
      return settings?.pose ? rankPose(recipe, staged) : staged;
    },
  };
}

import { combinedBounds, POSE_BUDGET, selectContacts } from './flush-contacts.js';
import { resolveFlushSteps } from './flush-resolve.js';
import { drainSteps } from './flush-search-runner.js';
import { nearTolerance, worldBounds } from './flush-search.js';

// Logical order is independent of how many hardware depth steps fit between two decal layers.
// A topological walk visits an edge once even if the contact chain is thousands of faces long.
export function wideRanks(ranks, edges) {
  const incoming = new Uint32Array(ranks.length);
  const heads = new Uint32Array(ranks.length);
  const links = new Uint32Array(edges.length / 2);
  for (let index = 0; index < edges.length; index += 2) {
    const back = edges[index];
    links[index / 2] = heads[back];
    heads[back] = index + 1;
    incoming[edges[index + 1]]++;
  }
  const ready = [];
  for (let id = 0; id < ranks.length; id++) if (!incoming[id]) ready.push(id);
  while (ready.length) {
    const back = ready.pop();
    for (let edge = heads[back]; edge; edge = links[(edge - 1) / 2]) {
      const front = edges[edge];
      ranks[front] = Math.max(ranks[front], ranks[back] + 1);
      if (--incoming[front] === 0) ready.push(front);
    }
  }
  // Positive indegrees are cycles and their unresolved dependants.
  return { ranks, overflow: incoming };
}

// Only split on a gap wider than any contact the narrow phase could accept. Restore input order
// inside each island because a tie between equal surfaces depends on it.
function islands(views) {
  let groups = [views.map((view, index) => ({ view, index, bounds: worldBounds(view) }))];
  for (let axis = 0; axis < 3; axis++) {
    const split = [];
    for (const group of groups) {
      let end = -Infinity;
      let current;
      for (const entry of group.sort((a, b) => a.bounds[axis] - b.bounds[axis])) {
        if (!current || entry.bounds[axis] > end + nearTolerance(Infinity)) {
          current = [];
          split.push(current);
        }
        current.push(entry);
        end = Math.max(end, entry.bounds[axis + 3]);
      }
    }
    groups = split;
  }
  return groups.map(group => group.sort((a, b) => a.index - b.index).map(entry => entry.view));
}

export function rankIslands(views, accurate, notes) {
  const frameRanks = new Map();
  let triangles = accurate ? 262144 : 32768;
  let pairs = accurate ? 524288 : 65536;
  let candidates = pairs * 2;
  let boxes = accurate ? 64000000 : 4000000;
  const total = views.reduce((sum, view) => sum + view.geometry.indices.length / 3, 0);
  // Keep the same comparison budgets. For large rigid assemblies of small
  // meshes the part sweep can fit more triangles into the first realtime frame.
  const smallParts = total > 32768 && views.every(view =>
    view.geometry === view.source?.geometry && view.geometry.indices.length <= 96);
  if (smallParts && !accurate) triangles = 65536;
  const groups = total > POSE_BUDGET.triangleBudget ? islands(views) : [views];
  for (const group of groups) {
    if (triangles <= 0 || boxes <= 0 || pairs <= 0 || candidates <= 0) {
      for (const view of group) notes.push({ reason: 'unchecked', part: view.name, triangles: view.geometry.indices.length / 3 });
      continue;
    }
    const pose = { moving: new Set(group), base: new Map(), originals: new Map(), selection: new Map(), frameRanks, wide: wideRanks, boxBudget: boxes, smallParts };
    if (!accurate && group.length > 1) {
      const entries = new Map(group.map(view => [view, view]));
      for (const note of selectContacts(entries, pose, combinedBounds(group))) notes.push(note);
    }
    const options = { triangleBudget: triangles, pairBudget: pairs, testedPairLimit: candidates };
    const result = drainSteps(resolveFlushSteps(group, options, pose));
    for (const note of result.leftovers) notes.push(note);
    triangles -= pose.searched;
    boxes -= pose.boxTests;
    pairs -= pose.pairs;
    candidates -= pose.candidates;
  }
  return frameRanks;
}

// Deterministic Weight Paint helpers for Studio: samples active weights cleanly and encodes pointer-dragged
// smears from weight-edits.js as compact vertex_group recipe field edits for one-step undo and replay.
import { meshEditSourceOf } from './agent-mesh.js';
import { meshBounds, vertexGroupNames, vertexGroupWeights } from './mesh-data.js';
import { MAX_MESH_EDITS } from './mesh-operations.js';
import { MAX_SMEAR_STEPS, MAX_STROKE_POINTS, sampleWeights, smearWeights } from './weight-edits.js';

const MAX_SPAN_ITEMS = 48;
const MAX_SPARSE_ITEMS = 7;
const GAP_STEPS = [6, 16, 48];
const WEIGHT_EPSILON = 1e-5;

function clampUnit(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function roundValue(value) {
  return Math.round(value * 1e6) / 1e6;
}

/** Projects normalized canvas coordinates onto the frontmost mesh surface point under `[normX, normY]`. */
export function surfacePointForNormalizedCanvasPoint(mesh, normX, normY) {
  if (!mesh || mesh.vertexCount === 0) return [0, 0, 0];
  const bounds = meshBounds(mesh);
  const spanX = Math.max(0, bounds.max[0] - bounds.min[0]);
  const spanY = Math.max(0, bounds.max[1] - bounds.min[1]);
  const spanZ = Math.max(0, bounds.max[2] - bounds.min[2]);
  const targetX = bounds.min[0] + clampUnit(normX) * spanX;
  if (spanY <= 1e-5 && spanZ > 1e-5) {
    return [targetX, bounds.min[1], bounds.min[2] + clampUnit(1 - normY) * spanZ];
  }
  const targetY = bounds.min[1] + clampUnit(1 - normY) * spanY;
  let bestDistanceSquared = Infinity;
  let bestZ = (bounds.min[2] + bounds.max[2]) * 0.5;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
    const deltaX = mesh.positions[vertex * 3] - targetX;
    const deltaY = mesh.positions[vertex * 3 + 1] - targetY;
    const vertexZ = mesh.positions[vertex * 3 + 2];
    const distanceSquared = deltaX * deltaX + deltaY * deltaY;
    if (distanceSquared < bestDistanceSquared - 1e-9 || (Math.abs(distanceSquared - bestDistanceSquared) <= 1e-9 && vertexZ > bestZ)) {
      bestDistanceSquared = distanceSquared;
      bestZ = vertexZ;
    }
  }
  return [targetX, targetY, bestZ];
}

/** Samples the active vertex group's weight under a normalized canvas point without changing the recipe. */
export function sampleWeightBrush(mesh, group, normPoint = null) {
  if (!mesh || mesh.vertexCount === 0) {
    return { ok: false, message: 'Select a mesh or shape first.' };
  }
  const groupName = group || 'weights';
  if (!vertexGroupNames(mesh).includes(groupName)) {
    return { ok: true, found: false, group: groupName, weight: 0, vertex: null, message: `No weights in ${groupName} yet; brush strength 0%` };
  }
  const canvasPoint = normPoint ?? [0.5, 0.5];
  const point = surfacePointForNormalizedCanvasPoint(mesh, canvasPoint[0], canvasPoint[1]);
  const sampled = sampleWeights(mesh, { point, group: groupName });
  const weight = clampUnit(sampled.weights[groupName]);
  return {
    ok: true,
    found: true,
    group: groupName,
    vertex: sampled.vertex,
    weight,
    message: `Sampled ${groupName} weight ${Math.round(weight * 100)}% (vertex ${sampled.vertex})`,
  };
}

function subsampleStroke(points) {
  if (points.length <= MAX_STROKE_POINTS) return points;
  const reduced = [];
  for (let slot = 0; slot < MAX_STROKE_POINTS; slot += 1) {
    const pick = Math.round((slot / (MAX_STROKE_POINTS - 1)) * (points.length - 1));
    const candidate = points[pick];
    const previous = reduced[reduced.length - 1];
    if (!previous || Math.hypot(candidate[0] - previous[0], candidate[1] - previous[1], candidate[2] - previous[2]) > 1e-6) {
      reduced.push(candidate);
    }
  }
  return reduced.length >= 2 ? reduced : [points[0], points[points.length - 1]];
}

function buildSmearStrokeAndRadius(mesh, normPoints, radius) {
  const bounds = meshBounds(mesh);
  const spanX = Math.max(1e-5, bounds.max[0] - bounds.min[0]);
  const spanY = Math.max(1e-5, bounds.max[1] - bounds.min[1]);
  const spanZ = Math.max(1e-5, bounds.max[2] - bounds.min[2]);
  let worldRadius = Math.max(spanX, spanY) * Math.max(0.05, radius * 0.5);

  let sourcePoints = normPoints;
  if (!Array.isArray(sourcePoints) || sourcePoints.length === 0) {
    sourcePoints = [[0.25, 0.5], [0.75, 0.5]];
  } else if (sourcePoints.length === 1) {
    const [normX, normY] = sourcePoints[0];
    const sweep = Math.max(0.08, Math.min(0.25, radius * 0.25));
    sourcePoints = [[clampUnit(normX - sweep), normY], [clampUnit(normX + sweep), normY]];
  }

  const worldPoints = [];
  for (const [normX, normY] of sourcePoints) {
    const point = surfacePointForNormalizedCanvasPoint(mesh, normX, normY);
    const previous = worldPoints[worldPoints.length - 1];
    if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1], point[2] - previous[2]) > 1e-6) {
      worldPoints.push(point);
    }
  }

  if (worldPoints.length < 2) {
    const center = worldPoints[0] ?? [(bounds.min[0] + bounds.max[0]) * 0.5, (bounds.min[1] + bounds.max[1]) * 0.5, (bounds.min[2] + bounds.max[2]) * 0.5];
    const step = Math.max(1e-3, Math.min(worldRadius, Math.max(spanX, spanY, spanZ) * 0.25));
    worldPoints.length = 0;
    if (bounds.max[0] - bounds.min[0] > 1e-5) {
      worldPoints.push([center[0] - step, center[1], center[2]], [center[0] + step, center[1], center[2]]);
    } else {
      worldPoints.push([center[0], center[1] - step, center[2]], [center[0], center[1] + step, center[2]]);
    }
  }

  const stroke = subsampleStroke(worldPoints);
  let totalLength = 0;
  for (let index = 1; index < stroke.length; index += 1) {
    totalLength += Math.hypot(
      stroke[index][0] - stroke[index - 1][0],
      stroke[index][1] - stroke[index - 1][1],
      stroke[index][2] - stroke[index - 1][2],
    );
  }
  const minSafeRadius = (totalLength * 4) / (MAX_SMEAR_STEPS - stroke.length);
  if (Number.isFinite(minSafeRadius) && minSafeRadius > worldRadius) {
    worldRadius = minSafeRadius * 1.05;
  }
  return { stroke, worldRadius: Math.max(1e-4, worldRadius) };
}

function buildRuns(changed, maxGap) {
  const spans = [];
  const singletons = [];
  let cursor = 0;
  while (cursor < changed.length) {
    const start = changed[cursor];
    let end = start;
    while (cursor + 1 < changed.length && changed[cursor + 1] - end <= maxGap && changed[cursor + 1] - start + 1 <= MAX_SPAN_ITEMS) {
      cursor += 1;
      end = changed[cursor];
    }
    if (end === start) singletons.push(start);
    else spans.push({ start, end });
    cursor += 1;
  }
  return { spans, singletons };
}

function spanEditForRange(group, start, end, afterWeights) {
  const weights = [];
  for (let vertex = start; vertex <= end; vertex += 1) {
    weights.push(roundValue(clampUnit(afterWeights[vertex])));
  }
  const condition = start === 0
    ? { lte: [{ attr: 'index' }, end] }
    : { and: [{ gte: [{ attr: 'index' }, start] }, { lte: [{ attr: 'index' }, end] }] };
  return {
    op: 'vertex_group',
    select: { all: true },
    name: group,
    field: {
      if: [
        condition,
        { item: [{ list: weights }, { sub: [{ attr: 'index' }, start] }] },
        { attr: 'group', name: group },
      ],
    },
  };
}

function sparseEditsForVertices(group, vertices, beforeWeights, afterWeights) {
  const edits = [];
  for (let offset = 0; offset < vertices.length; offset += MAX_SPARSE_ITEMS) {
    const chunk = vertices.slice(offset, offset + MAX_SPARSE_ITEMS);
    const terms = chunk.map(vertex => ({
      mul: [
        { eq: [{ attr: 'index' }, vertex] },
        roundValue(afterWeights[vertex] - beforeWeights[vertex]),
      ],
    }));
    edits.push({
      op: 'vertex_group',
      select: { all: true },
      name: group,
      field: { saturate: { add: [{ attr: 'group', name: group }, ...terms] } },
    });
  }
  return edits;
}

/** Encodes weight differences into bounded vertex_group field edits that replay identically from the recipe. */
export function encodeWeightDiffEdits(group, beforeWeights, afterWeights, createGroupFirst = false, existingEditCount = 0) {
  const changed = [];
  for (let vertex = 0; vertex < afterWeights.length; vertex += 1) {
    if (Math.abs(afterWeights[vertex] - beforeWeights[vertex]) > WEIGHT_EPSILON) {
      changed.push(vertex);
    }
  }
  const prefix = createGroupFirst ? [{ op: 'vertex_group', select: { all: true }, name: group, weight: 0 }] : [];
  if (changed.length === 0) return prefix;

  const remaining = Math.max(0, MAX_MESH_EDITS - existingEditCount);
  let chosenEdits = null;
  for (const maxGap of GAP_STEPS) {
    const { spans, singletons } = buildRuns(changed, maxGap);
    const candidate = [
      ...prefix,
      ...spans.map(({ start, end }) => spanEditForRange(group, start, end, afterWeights)),
      ...sparseEditsForVertices(group, singletons, beforeWeights, afterWeights),
    ];
    chosenEdits = candidate;
    if (candidate.length <= remaining) break;
  }
  if (chosenEdits.length > remaining) {
    throw new RangeError(`Smear needs ${chosenEdits.length} edits, above the ${remaining} remaining mesh edit slots.`);
  }
  return chosenEdits;
}

/** Computes a deterministic smear stroke over the active vertex group and plans its one-step recipe edits. */
export function planSmearWeightEdits({
  partGeometry,
  currentMesh,
  group,
  normPoints,
  radius,
  strength,
  existingEditCount = 0,
}) {
  const editSource = partGeometry ? meshEditSourceOf(partGeometry) : null;
  const targetMesh = editSource?.mesh ?? currentMesh;
  if (!targetMesh || targetMesh.vertexCount === 0) {
    return { ok: false, edits: [], changedCount: 0, message: 'Select a mesh or shape first.' };
  }
  const groupName = group || 'weights';
  if (!vertexGroupNames(targetMesh).includes(groupName)) {
    return {
      ok: true,
      edits: [{ op: 'vertex_group', select: { all: true }, name: groupName, weight: 0 }],
      changedCount: 0,
      message: `Initialized empty vertex group ${groupName}`,
    };
  }

  const beforeWeights = vertexGroupWeights(targetMesh, groupName);
  const { stroke, worldRadius } = buildSmearStrokeAndRadius(targetMesh, normPoints, radius);
  const { mesh: smearedMesh } = smearWeights(targetMesh, {
    group: groupName,
    stroke,
    radius: worldRadius,
    strength: clampUnit(strength),
  });
  const afterWeights = vertexGroupWeights(smearedMesh, groupName);
  let changedCount = 0;
  for (let vertex = 0; vertex < afterWeights.length; vertex += 1) {
    if (Math.abs(afterWeights[vertex] - beforeWeights[vertex]) > WEIGHT_EPSILON) changedCount += 1;
  }
  const edits = encodeWeightDiffEdits(groupName, beforeWeights, afterWeights, false, existingEditCount);
  return {
    ok: true,
    edits,
    changedCount,
    message: changedCount > 0 ? `Smeared ${groupName} weights across ${changedCount} vertices` : `Smeared ${groupName} (no weight change under stroke)`,
  };
}

// Option handling for the inset edits: boundary, relative, outset, edgeRail and even. Kept apart from mesh-ops.js so the
// default inset stays the plain code path and only an inset that asks for one of these reads this file.

export const INSET_FLAG_NAMES = Object.freeze(['boundary', 'relative', 'outset', 'edgeRail', 'even']);

const INSET_FLAG_DEFAULTS = Object.freeze({ boundary: true, relative: false, outset: false, edgeRail: false, even: true });

// Smallest cosine an even corner may divide by, so a very sharp corner cannot throw its vertex far away.
export const INSET_MINIMUM_COSINE = 0.25;

/** Read the inset flags, each a boolean with its default (boundary true, even true, the rest false), naming a bad value. */
export function readInsetFlags(options) {
  const flags = {};
  for (const name of INSET_FLAG_NAMES) {
    const value = options[name];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new TypeError(`inset ${name} is ${JSON.stringify(value)}; pass true or false (default ${INSET_FLAG_DEFAULTS[name]}).`);
    }
    flags[name] = value ?? INSET_FLAG_DEFAULTS[name];
  }
  return flags;
}

/** Mean length of the given boundary edges, the "face size" a relative inset scales its thickness by. */
export function meanEdgeLength(edges, point) {
  let total = 0;
  for (const edge of edges) {
    const from = point(edge.from);
    const to = point(edge.to);
    total += Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  }
  return total / edges.length;
}

/**
 * For every vertex of the faces, the unit directions along the faces' own inner edges (edges two of the faces share)
 * that leave it. An edge rail inset slides a corner along one of these instead of along the corner bisector.
 */
export function innerEdgeDirections(edit, faces) {
  const uses = new Map();
  const cycles = faces.map(face => edit.faceVertices(face));
  for (const vertices of cycles) {
    vertices.forEach((vertex, index) => {
      const next = vertices[(index + 1) % vertices.length];
      const key = vertex < next ? `${vertex}:${next}` : `${next}:${vertex}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    });
  }
  const directions = new Map();
  const add = (vertex, other) => {
    const from = edit.vertexPosition(vertex);
    const to = edit.vertexPosition(other);
    const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const length = Math.hypot(delta[0], delta[1], delta[2]);
    if (length === 0) return;
    const list = directions.get(vertex) ?? [];
    list.push([delta[0] / length, delta[1] / length, delta[2] / length]);
    directions.set(vertex, list);
  };
  const added = new Set();
  for (const vertices of cycles) {
    vertices.forEach((vertex, index) => {
      const next = vertices[(index + 1) % vertices.length];
      const key = vertex < next ? `${vertex}:${next}` : `${next}:${vertex}`;
      if (uses.get(key) < 2 || added.has(key)) return;
      added.add(key);
      add(vertex, next);
      add(next, vertex);
    });
  }
  return directions;
}

/** The rail direction whose push along `inward` is largest, or null when no inner edge leads inward. */
export function bestRail(candidates, inward) {
  let best = null;
  let bestDot = 1e-6;
  for (const candidate of candidates ?? []) {
    const alignment = candidate[0] * inward[0] + candidate[1] * inward[1] + candidate[2] * inward[2];
    if (alignment > bestDot) {
      best = candidate;
      bestDot = alignment;
    }
  }
  return best ? { direction: best, alignment: bestDot } : null;
}

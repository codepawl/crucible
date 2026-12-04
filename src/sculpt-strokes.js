// Brush strokes shared by sculptGeometry (triangle geometry) and the sculpt mesh edit (polygon meshes). A stroke moves
// groups of coincident vertices: each group has a point, a unit normal, a mask weight in [0, 1], and neighbours for smoothing.

export const STROKE_TYPES = ['inflate', 'displace', 'smooth', 'draw', 'clay', 'grab', 'pinch', 'crease', 'flatten', 'scrape', 'mask', 'smooth_mask'];
export const FALLOFF_TYPES = ['smooth', 'sphere', 'sharp', 'linear', 'constant'];
export const SYMMETRY_AXES = ['x', 'y', 'z'];
const EXTRA_FIELDS = { displace: ['direction'], grab: ['delta'], crease: ['pinch'] };

export function finite(value, name) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new TypeError(`${name} must be a finite Float32 value.`);
  }
  return value;
}

function vector(input, name) {
  if ((!Array.isArray(input) && !ArrayBuffer.isView(input)) || input.length !== 3) {
    throw new TypeError(`${name} must contain three components.`);
  }
  return Array.from(input, value => finite(value, name));
}

export function normalizeSymmetry(symmetry) {
  if (symmetry === undefined) return [];
  if (!Array.isArray(symmetry)) throw new TypeError('Sculpt symmetry must be an array of axes from x, y, z.');
  const seen = new Set();
  for (const axis of symmetry) {
    if (!SYMMETRY_AXES.includes(axis)) throw new TypeError(`Sculpt symmetry axis must be x, y or z, not "${axis}".`);
    seen.add(axis);
  }
  return Array.from(seen);
}

export function expandSymmetryStrokes(strokes, symmetry = []) {
  const axes = normalizeSymmetry(symmetry);
  if (!axes.length) return strokes;
  const xSigns = axes.includes('x') ? [1, -1] : [1];
  const ySigns = axes.includes('y') ? [1, -1] : [1];
  const zSigns = axes.includes('z') ? [1, -1] : [1];
  const expanded = [];
  for (const stroke of strokes) {
    for (const signZ of zSigns) {
      for (const signY of ySigns) {
        for (const signX of xSigns) {
          expanded.push({
            ...stroke,
            center: [stroke.center[0] * signX, stroke.center[1] * signY, stroke.center[2] * signZ],
            direction: stroke.direction ? [stroke.direction[0] * signX, stroke.direction[1] * signY, stroke.direction[2] * signZ] : undefined,
            delta: stroke.delta ? [stroke.delta[0] * signX, stroke.delta[1] * signY, stroke.delta[2] * signZ] : undefined,
          });
        }
      }
    }
  }
  return expanded;
}

export function prepareStrokes(strokes) {
  return strokes.map(stroke => {
    if (!STROKE_TYPES.includes(stroke?.type)) {
      throw new TypeError(`Sculpt stroke type must be one of ${STROKE_TYPES.join(', ')}.`);
    }
    const allowed = ['type', 'center', 'radius', 'strength', 'falloff', ...(EXTRA_FIELDS[stroke.type] ?? [])];
    const unsupported = Object.keys(stroke).find(key => !allowed.includes(key));
    if (unsupported) throw new TypeError(`Sculpt ${stroke.type} stroke does not take "${unsupported.slice(0, 32)}"; remove it.`);
    const center = vector(stroke.center, 'center');
    const radius = finite(stroke.radius, 'radius');
    const strength = finite(stroke.strength, 'strength');
    if (Math.fround(radius) <= 0) throw new RangeError('Brush radius must remain positive at Float32 precision.');
    if (['smooth', 'smooth_mask', 'flatten'].includes(stroke.type) && (strength < 0 || strength > 1)) {
      throw new RangeError('Smooth strength must be within zero and one.');
    }
    if (['pinch', 'scrape', 'mask'].includes(stroke.type) && (strength < -1 || strength > 1)) {
      throw new RangeError('Brush strength must be within -1 and 1.');
    }
    const falloff = stroke.falloff ?? 'smooth';
    if (!FALLOFF_TYPES.includes(falloff)) {
      throw new TypeError(`Sculpt falloff must be one of ${FALLOFF_TYPES.join(', ')}.`);
    }
    const prepared = { type: stroke.type, center, radius, strength, falloff };
    if (stroke.type === 'displace') {
      const direction = vector(stroke.direction, 'direction');
      const length = Math.hypot(...direction);
      if (length === 0) throw new RangeError('Displace direction cannot be zero.');
      prepared.direction = direction.map(value => value / length);
    } else if (stroke.type === 'grab') {
      prepared.delta = vector(stroke.delta, 'delta');
    } else if (stroke.type === 'crease') {
      const pinch = stroke.pinch === undefined ? 0.5 : finite(stroke.pinch, 'pinch');
      if (pinch < 0 || pinch > 1) throw new RangeError('Crease pinch must be within zero and one.');
      prepared.pinch = pinch;
    }
    return prepared;
  });
}

function falloffWeight(kind, relative) {
  if (kind === 'sphere') return Math.sqrt(Math.max(0, 1 - relative * relative));
  if (kind === 'sharp') return (1 - relative) ** 2;
  if (kind === 'linear') return 1 - relative;
  if (kind === 'constant') return 1;
  return 1 - relative ** 3 * (10 + relative * (-15 + 6 * relative));
}

function sampleAreaFrame(hits) {
  let weightSum = 0;
  const center = [0, 0, 0];
  const normal = [0, 0, 0];
  for (const { group, falloff } of hits) {
    weightSum += falloff;
    for (let axis = 0; axis < 3; axis++) {
      center[axis] += group.point[axis] * falloff;
      normal[axis] += group.normal[axis] * falloff;
    }
  }
  const normalLength = Math.hypot(...normal);
  if (weightSum <= 0 || normalLength <= 0) return null;
  return {
    center: center.map(value => value / weightSum),
    normal: normal.map(value => value / normalLength),
  };
}

function addOffset(point, offset, scale) {
  for (let axis = 0; axis < 3; axis++) point[axis] += offset[axis] * scale;
}

export function applyStroke(groups, stroke) {
  if (stroke.strength === 0) return;
  const falloffKind = stroke.falloff ?? 'smooth';
  const hits = [];
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const distance = Math.hypot(
      group.point[0] - stroke.center[0],
      group.point[1] - stroke.center[1],
      group.point[2] - stroke.center[2],
    );
    if (distance >= stroke.radius) continue;
    const falloff = falloffWeight(falloffKind, distance / stroke.radius);
    if (falloff !== 0) hits.push({ group, index, falloff });
  }
  if (!hits.length) return;

  if (stroke.type === 'smooth') {
    const next = hits.map(({ group, falloff }) => {
      if (!group.neighbors.size) return [...group.point];
      const mean = [0, 0, 0];
      const count = group.neighbors.size;
      for (const neighbor of group.neighbors) {
        for (let axis = 0; axis < 3; axis++) mean[axis] += groups[neighbor].point[axis] / count;
      }
      const weight = stroke.strength * falloff * (1 - (group.mask ?? 0));
      return group.point.map((value, axis) => value + (mean[axis] - value) * weight);
    });
    hits.forEach(({ group }, hitIndex) => { group.point = next[hitIndex]; });
  } else if (stroke.type === 'smooth_mask') {
    const next = hits.map(({ group, falloff }) => {
      const current = group.mask ?? 0;
      if (!group.neighbors.size) return current;
      let mean = 0;
      for (const neighbor of group.neighbors) mean += (groups[neighbor].mask ?? 0) / group.neighbors.size;
      return Math.max(0, Math.min(1, current + (mean - current) * stroke.strength * falloff));
    });
    hits.forEach(({ group }, hitIndex) => { group.mask = next[hitIndex]; });
  } else if (stroke.type === 'mask') {
    for (const { group, falloff } of hits) {
      group.mask = Math.max(0, Math.min(1, (group.mask ?? 0) + stroke.strength * falloff));
    }
  } else if (stroke.type === 'inflate' || stroke.type === 'displace' || stroke.type === 'grab') {
    for (const { group, falloff } of hits) {
      const scale = stroke.strength * falloff * (1 - (group.mask ?? 0));
      const vectorOffset = stroke.type === 'inflate' ? group.normal : (stroke.type === 'displace' ? stroke.direction : stroke.delta);
      addOffset(group.point, vectorOffset, scale);
    }
  } else if (stroke.type === 'pinch') {
    for (const { group, falloff } of hits) {
      const weight = stroke.strength * falloff * (1 - (group.mask ?? 0));
      for (let axis = 0; axis < 3; axis++) group.point[axis] += (stroke.center[axis] - group.point[axis]) * weight;
    }
  } else {
    const frame = sampleAreaFrame(hits);
    if (!frame) return;
    if (stroke.type === 'draw') {
      for (const { group, falloff } of hits) addOffset(group.point, frame.normal, stroke.strength * falloff * (1 - (group.mask ?? 0)));
    } else if (stroke.type === 'crease') {
      const pinchFactor = (stroke.pinch ?? 0.5) * Math.min(1, Math.abs(stroke.strength));
      for (const { group, falloff } of hits) {
        const unmasked = 1 - (group.mask ?? 0);
        const pinchWeight = pinchFactor * falloff * unmasked;
        for (let axis = 0; axis < 3; axis++) group.point[axis] += (stroke.center[axis] - group.point[axis]) * pinchWeight;
        addOffset(group.point, frame.normal, stroke.strength * falloff * unmasked);
      }
    } else {
      const planeOrigin = stroke.type === 'clay'
        ? frame.center.map((value, axis) => value + frame.normal[axis] * stroke.strength)
        : frame.center;
      for (const { group, falloff } of hits) {
        const unmasked = 1 - (group.mask ?? 0);
        const signedDistance = (group.point[0] - planeOrigin[0]) * frame.normal[0]
          + (group.point[1] - planeOrigin[1]) * frame.normal[1]
          + (group.point[2] - planeOrigin[2]) * frame.normal[2];
        let scale = 0;
        if (stroke.type === 'clay') scale = -signedDistance * falloff * unmasked;
        else if (stroke.type === 'flatten') scale = -signedDistance * stroke.strength * falloff * unmasked;
        else if (stroke.type === 'scrape' && ((stroke.strength > 0 && signedDistance > 0) || (stroke.strength < 0 && signedDistance < 0))) {
          scale = -signedDistance * Math.abs(stroke.strength) * falloff * unmasked;
        }
        if (scale !== 0) addOffset(group.point, frame.normal, scale);
      }
    }
  }

  for (const { group } of hits) {
    for (const value of group.point) finite(value, 'Sculpt result');
  }
}

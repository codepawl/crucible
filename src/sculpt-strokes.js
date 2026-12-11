// Brush strokes shared by sculptGeometry (triangle geometry) and the sculpt mesh edit (polygon meshes). A stroke moves
// groups of coincident vertices: each group has a point, a unit normal, a mask weight in [0, 1], and neighbours for smoothing.

export const STROKE_TYPES = [
  'inflate', 'displace', 'smooth', 'draw', 'drawSharp', 'clay', 'clayStrips', 'layer', 'blob',
  'grab', 'snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth',
  'pinch', 'crease', 'flatten', 'scrape', 'multiplaneScrape', 'fill', 'slideRelax',
  'mask', 'smooth_mask', 'invert_mask', 'faceSet',
];
export const FALLOFF_TYPES = ['smooth', 'sphere', 'sharp', 'linear', 'constant'];
export const SYMMETRY_AXES = ['x', 'y', 'z'];
const EXTRA_FIELDS = {
  displace: ['direction'],
  grab: ['delta'],
  crease: ['pinch'],
  snakeHook: ['delta'],
  elasticDeform: ['delta'],
  thumb: ['delta'],
  rotate: ['delta'],
  pose: ['delta'],
  nudge: ['delta'],
  cloth: ['delta'],
};
const OPTIONAL_DELTA_TYPES = new Set(['snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth']);
const UNIT_CLAMP_TYPES = new Set(['smooth', 'smooth_mask', 'slideRelax', 'flatten']);
const SIGNED_UNIT_CLAMP_TYPES = new Set(['pinch', 'scrape', 'fill', 'mask']);
const AREA_FRAME_TYPES = new Set([
  'draw', 'drawSharp', 'clay', 'clayStrips', 'layer', 'crease', 'flatten', 'scrape',
  'multiplaneScrape', 'fill', 'snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth',
]);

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
    const seenCenters = stroke.type === 'invert_mask' ? new Set() : null;
    for (const signZ of zSigns) {
      for (const signY of ySigns) {
        for (const signX of xSigns) {
          const center = [stroke.center[0] * signX, stroke.center[1] * signY, stroke.center[2] * signZ];
          if (seenCenters) {
            const key = center.join(',');
            if (seenCenters.has(key)) continue;
            seenCenters.add(key);
          }
          expanded.push({
            ...stroke,
            center,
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
    if (UNIT_CLAMP_TYPES.has(stroke.type) && (strength < 0 || strength > 1)) {
      throw new RangeError('Smooth strength must be within zero and one.');
    }
    if (SIGNED_UNIT_CLAMP_TYPES.has(stroke.type) && (strength < -1 || strength > 1)) {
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
    } else if (OPTIONAL_DELTA_TYPES.has(stroke.type) && stroke.delta !== undefined) {
      prepared.delta = vector(stroke.delta, 'delta');
    } else if (stroke.type === 'crease') {
      const pinch = stroke.pinch === undefined ? 0.5 : finite(stroke.pinch, 'pinch');
      if (pinch < 0 || pinch > 1) throw new RangeError('Crease pinch must be within zero and one.');
      prepared.pinch = pinch;
    }
    return prepared;
  });
}

export function falloffWeight(kind, relative) {
  if (kind === 'sphere') return Math.sqrt(Math.max(0, 1 - relative * relative));
  if (kind === 'sharp') return (1 - relative) ** 2;
  if (kind === 'linear') return 1 - relative;
  if (kind === 'constant') return 1;
  return 1 - relative ** 3 * (10 + relative * (-15 + 6 * relative));
}

function dotVector(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function normalizeVector(input, fallback) {
  const length = Math.hypot(input[0], input[1], input[2]);
  return length > 1e-9 ? [input[0] / length, input[1] / length, input[2] / length] : [...fallback];
}

function projectOntoPlane(input, normal) {
  const proj = dotVector(input, normal);
  return [input[0] - normal[0] * proj, input[1] - normal[1] * proj, input[2] - normal[2] * proj];
}

function unitTangentFor(normal) {
  const ref = Math.abs(normal[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  return normalizeVector([
    ref[1] * normal[2] - ref[2] * normal[1],
    ref[2] * normal[0] - ref[0] * normal[2],
    ref[0] * normal[1] - ref[1] * normal[0],
  ], [0, 0, 1]);
}

function rotatePointAroundAxis(point, origin, axis, angle) {
  const offset = [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
  const cosAngle = Math.cos(angle);
  const sinAngle = Math.sin(angle);
  const axisDot = dotVector(axis, offset) * (1 - cosAngle);
  const cross = [
    axis[1] * offset[2] - axis[2] * offset[1],
    axis[2] * offset[0] - axis[0] * offset[2],
    axis[0] * offset[1] - axis[1] * offset[0],
  ];
  return [
    origin[0] + offset[0] * cosAngle + cross[0] * sinAngle + axis[0] * axisDot,
    origin[1] + offset[1] * cosAngle + cross[1] * sinAngle + axis[1] * axisDot,
    origin[2] + offset[2] * cosAngle + cross[2] * sinAngle + axis[2] * axisDot,
  ];
}

export function sampleAreaFrame(hits) {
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

function neighborMeanPoint(groups, group) {
  const mean = [0, 0, 0];
  const count = group.neighbors.size;
  for (const neighbor of group.neighbors) {
    for (let axis = 0; axis < 3; axis++) mean[axis] += groups[neighbor].point[axis] / count;
  }
  return mean;
}

function applyAreaStroke(hits, stroke, frame) {
  const { type, strength, center, radius } = stroke;
  if (type === 'draw' || type === 'drawSharp') {
    const isSharp = type === 'drawSharp';
    const pinchFactor = isSharp ? 0.25 * Math.min(1, Math.abs(strength)) : 0;
    for (const { group, falloff } of hits) {
      const unmasked = 1 - (group.mask ?? 0);
      const shaped = isSharp ? falloff * falloff : falloff;
      if (pinchFactor > 0) {
        const pinchWeight = pinchFactor * falloff * unmasked;
        for (let axis = 0; axis < 3; axis++) group.point[axis] += (center[axis] - group.point[axis]) * pinchWeight;
      }
      addOffset(group.point, frame.normal, strength * shaped * unmasked);
    }
    return;
  }
  if (type === 'crease') {
    const pinchFactor = (stroke.pinch ?? 0.5) * Math.min(1, Math.abs(strength));
    for (const { group, falloff } of hits) {
      const unmasked = 1 - (group.mask ?? 0);
      const pinchWeight = pinchFactor * falloff * unmasked;
      for (let axis = 0; axis < 3; axis++) group.point[axis] += (center[axis] - group.point[axis]) * pinchWeight;
      addOffset(group.point, frame.normal, strength * falloff * unmasked);
    }
    return;
  }
  if (type === 'multiplaneScrape') {
    const tangent = unitTangentFor(frame.normal);
    const positiveNormal = normalizeVector([
      frame.normal[0] + tangent[0] * 0.4,
      frame.normal[1] + tangent[1] * 0.4,
      frame.normal[2] + tangent[2] * 0.4,
    ], frame.normal);
    const negativeNormal = normalizeVector([
      frame.normal[0] - tangent[0] * 0.4,
      frame.normal[1] - tangent[1] * 0.4,
      frame.normal[2] - tangent[2] * 0.4,
    ], frame.normal);
    for (const { group, falloff } of hits) {
      const side = dotVector([
        group.point[0] - frame.center[0],
        group.point[1] - frame.center[1],
        group.point[2] - frame.center[2],
      ], tangent);
      const planeNormal = side >= 0 ? positiveNormal : negativeNormal;
      const signedDistance = (group.point[0] - frame.center[0]) * planeNormal[0]
        + (group.point[1] - frame.center[1]) * planeNormal[1]
        + (group.point[2] - frame.center[2]) * planeNormal[2];
      if ((strength > 0 && signedDistance > 0) || (strength < 0 && signedDistance < 0)) {
        const scale = -signedDistance * Math.min(1, Math.abs(strength)) * falloff * (1 - (group.mask ?? 0));
        addOffset(group.point, planeNormal, scale);
      }
    }
    return;
  }
  if (type === 'rotate') {
    for (const { group, falloff } of hits) {
      const angle = strength * falloff * (1 - (group.mask ?? 0));
      group.point = rotatePointAroundAxis(group.point, frame.center, frame.normal, angle);
    }
    return;
  }
  if (type === 'snakeHook' || type === 'elasticDeform' || type === 'pose' || type === 'thumb' || type === 'nudge' || type === 'cloth') {
    const tangentFallback = unitTangentFor(frame.normal);
    const drag = stroke.delta ?? (type === 'thumb' || type === 'nudge' || type === 'pose' ? tangentFallback : frame.normal);
    const dragDir = normalizeVector(drag, frame.normal);
    const pivot = [
      frame.center[0] - frame.normal[0] * (radius * 0.5),
      frame.center[1] - frame.normal[1] * (radius * 0.5),
      frame.center[2] - frame.normal[2] * (radius * 0.5),
    ];
    for (const { group, falloff, distance } of hits) {
      const unmasked = 1 - (group.mask ?? 0);
      if (type === 'snakeHook') {
        addOffset(group.point, drag, strength * falloff * falloff * unmasked);
        const radial = projectOntoPlane([
          center[0] - group.point[0],
          center[1] - group.point[1],
          center[2] - group.point[2],
        ], dragDir);
        addOffset(group.point, radial, 0.2 * Math.min(1, Math.abs(strength)) * falloff * unmasked);
      } else if (type === 'elasticDeform') {
        const kelvinFalloff = 0.75 * falloff + 0.25 * falloff * falloff;
        addOffset(group.point, drag, strength * kelvinFalloff * unmasked);
        const radial = projectOntoPlane([
          group.point[0] - center[0],
          group.point[1] - center[1],
          group.point[2] - center[2],
        ], dragDir);
        addOffset(group.point, radial, -0.12 * falloff * (1 - falloff) * strength * unmasked);
      } else if (type === 'pose') {
        const pivotDistance = Math.hypot(group.point[0] - pivot[0], group.point[1] - pivot[1], group.point[2] - pivot[2]);
        const lever = Math.min(1.5, pivotDistance / Math.max(1e-6, radius));
        addOffset(group.point, drag, strength * (0.5 + 0.5 * falloff) * lever * unmasked);
      } else if (type === 'thumb') {
        const tangentDrag = projectOntoPlane(drag, frame.normal);
        addOffset(group.point, tangentDrag, strength * falloff * unmasked);
        const signedDistance = dotVector([
          group.point[0] - frame.center[0],
          group.point[1] - frame.center[1],
          group.point[2] - frame.center[2],
        ], frame.normal);
        addOffset(group.point, frame.normal, -signedDistance * 0.35 * Math.min(1, Math.abs(strength)) * falloff * unmasked);
      } else if (type === 'nudge') {
        const tangentDrag = projectOntoPlane(drag, group.normal);
        addOffset(group.point, tangentDrag, strength * falloff * unmasked);
      } else {
        const fold = Math.cos((distance / radius) * Math.PI * 3) * 0.5;
        addOffset(group.point, frame.normal, strength * fold * falloff * unmasked);
        if (stroke.delta) addOffset(group.point, stroke.delta, strength * falloff * 0.5 * unmasked);
      }
    }
    return;
  }

  const isClayFamily = type === 'clay' || type === 'clayStrips' || type === 'layer';
  const planeOrigin = isClayFamily
    ? frame.center.map((value, axis) => value + frame.normal[axis] * strength)
    : frame.center;
  for (const { group, falloff } of hits) {
    const unmasked = 1 - (group.mask ?? 0);
    const signedDistance = (group.point[0] - planeOrigin[0]) * frame.normal[0]
      + (group.point[1] - planeOrigin[1]) * frame.normal[1]
      + (group.point[2] - planeOrigin[2]) * frame.normal[2];
    let scale = 0;
    if (type === 'clay') scale = -signedDistance * falloff * unmasked;
    else if (type === 'clayStrips') scale = -signedDistance * Math.min(1, falloff * 1.4) * 0.85 * unmasked;
    else if (type === 'layer') {
      const cap = Math.abs(strength);
      const clamped = Math.max(-cap, Math.min(cap, -signedDistance));
      scale = clamped * falloff * unmasked;
    } else if (type === 'flatten') scale = -signedDistance * strength * falloff * unmasked;
    else if (type === 'scrape' && ((strength > 0 && signedDistance > 0) || (strength < 0 && signedDistance < 0))) {
      scale = -signedDistance * Math.abs(strength) * falloff * unmasked;
    } else if (type === 'fill' && ((strength > 0 && signedDistance < 0) || (strength < 0 && signedDistance > 0))) {
      scale = -signedDistance * Math.min(1, Math.abs(strength)) * falloff * unmasked;
    }
    if (scale !== 0) addOffset(group.point, frame.normal, scale);
  }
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
    if (falloff !== 0) hits.push({ group, index, falloff, distance });
  }
  if (!hits.length) return;

  if (stroke.type === 'faceSet') return;

  if (stroke.type === 'smooth' || stroke.type === 'slideRelax') {
    const isRelax = stroke.type === 'slideRelax';
    const next = hits.map(({ group, falloff }) => {
      if (!group.neighbors.size) return [...group.point];
      const mean = neighborMeanPoint(groups, group);
      const rawDiff = [mean[0] - group.point[0], mean[1] - group.point[1], mean[2] - group.point[2]];
      const diff = isRelax ? projectOntoPlane(rawDiff, group.normal) : rawDiff;
      const weight = stroke.strength * falloff * (1 - (group.mask ?? 0));
      return [group.point[0] + diff[0] * weight, group.point[1] + diff[1] * weight, group.point[2] + diff[2] * weight];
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
  } else if (stroke.type === 'invert_mask') {
    for (const { group } of hits) {
      group.mask = 1 - (group.mask ?? 0);
    }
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
  } else if (stroke.type === 'blob') {
    for (const { group, falloff } of hits) {
      const sphereWeight = Math.sqrt(falloff);
      const radial = normalizeVector([
        group.point[0] - stroke.center[0],
        group.point[1] - stroke.center[1],
        group.point[2] - stroke.center[2],
      ], group.normal);
      const direction = [
        group.normal[0] * 0.6 + radial[0] * 0.4,
        group.normal[1] * 0.6 + radial[1] * 0.4,
        group.normal[2] * 0.6 + radial[2] * 0.4,
      ];
      addOffset(group.point, direction, stroke.strength * sphereWeight * (1 - (group.mask ?? 0)));
    }
  } else if (stroke.type === 'pinch') {
    for (const { group, falloff } of hits) {
      const weight = stroke.strength * falloff * (1 - (group.mask ?? 0));
      for (let axis = 0; axis < 3; axis++) group.point[axis] += (stroke.center[axis] - group.point[axis]) * weight;
    }
  } else if (AREA_FRAME_TYPES.has(stroke.type)) {
    const frame = sampleAreaFrame(hits);
    if (!frame) return;
    applyAreaStroke(hits, stroke, frame);
  }

  for (const { group } of hits) {
    for (const value of group.point) finite(value, 'Sculpt result');
  }
}

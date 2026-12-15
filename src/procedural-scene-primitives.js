// Declarative procedural scene primitives for crucible.scene (#4145):
// 1. Per-vertex RGB colors (`colors`) on mesh, lathe, extrude, and foliageCard geometries.
// 2. Procedural alpha-cutout foliage / branch cards (`foliageCard` geometry + `foliage` material pattern).
// 3. Lightweight axis-aligned travelling sine wave vertex deformer (`wave`), static or driven by `waveTime`.
import { invalidField } from './field-error.js';

export const FOLIAGE_CARD_SPECIES = Object.freeze(['maple', 'pine', 'reed', 'fern']);
export const WAVE_AXIS_NAMES = Object.freeze(['x', 'y', 'z']);
const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const MAX_FOLIAGE_CARDS = 32;
const VERTICES_PER_FOLIAGE_CARD = 8;
const MAX_VERTEX_COLOR_COMPONENTS = 3_000_000;

function seededUnit(seed) {
  let state = (Math.floor(seed) >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function finiteInRange(value, minimum, maximum, field, example) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidField(field, value, `a number from ${minimum} to ${maximum}, such as ${example}`);
  }
  return value;
}

function integerInRange(value, minimum, maximum, field, example) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalidField(field, value, `a whole number from ${minimum} to ${maximum}, such as ${example}`);
  }
  return value;
}

/** Validates the `colors` option on a recipe geometry before full geometry generation. */
export function validateVertexColorsOption(colors) {
  if (!Array.isArray(colors) || colors.length === 0) {
    throw invalidField('colors', colors, 'a non-empty list of RGB triplets [[r, g, b], ...] or flat numbers [r, g, b, ...] in 0 to 1', TypeError);
  }
  const nested = Array.isArray(colors[0]);
  if (nested) {
    if (colors.length * 3 > MAX_VERTEX_COLOR_COMPONENTS) {
      throw invalidField('colors', `${colors.length} triplets`, `at most ${MAX_VERTEX_COLOR_COMPONENTS / 3} vertex colors`);
    }
    for (let index = 0; index < colors.length; index += 1) {
      const triplet = colors[index];
      if (!Array.isArray(triplet) || triplet.length !== 3) {
        throw invalidField(`colors[${index}]`, triplet, 'three linear RGB numbers in 0 to 1, such as [0.8, 0.3, 0.1]');
      }
      for (let channel = 0; channel < 3; channel += 1) {
        finiteInRange(triplet[channel], 0, 1, `colors[${index}][${channel}]`, 0.5);
      }
    }
    return colors.length;
  }
  if (colors.length % 3 !== 0 || colors.length > MAX_VERTEX_COLOR_COMPONENTS) {
    throw invalidField('colors', `${colors.length} numbers`, 'a multiple of 3 linear RGB numbers in 0 to 1 (3 per vertex)');
  }
  for (let index = 0; index < colors.length; index += 1) {
    finiteInRange(colors[index], 0, 1, `colors[${index}]`, 0.5);
  }
  return colors.length / 3;
}

/** Attaches validated per-vertex linear RGB `colors` (`Float32Array`) onto a generated geometry. */
export function applyVertexColors(geometry, colors) {
  const providedVertices = validateVertexColorsOption(colors);
  const expectedVertices = geometry.positions.length / 3;
  if (providedVertices !== expectedVertices) {
    throw invalidField(
      'colors',
      `${providedVertices} vertex colors`,
      `${expectedVertices} RGB vertex colors matching this geometry's vertex count (${expectedVertices * 3} flat numbers or ${expectedVertices} [r, g, b] triplets)`,
    );
  }
  const flat = new Float32Array(expectedVertices * 3);
  if (Array.isArray(colors[0])) {
    for (let vertex = 0; vertex < expectedVertices; vertex += 1) {
      const triplet = colors[vertex];
      flat[vertex * 3] = triplet[0];
      flat[vertex * 3 + 1] = triplet[1];
      flat[vertex * 3 + 2] = triplet[2];
    }
  } else {
    flat.set(colors);
  }
  return { ...geometry, colors: flat };
}

/** Validates and normalizes the declarative travelling sine `wave` deformer on a recipe geometry. */
export function normalizeWaveOption(wave) {
  if (!wave || typeof wave !== 'object' || Array.isArray(wave)) {
    throw invalidField('wave', wave, 'an object such as { "axis": "z", "displaceAxis": "x", "amplitude": 0.1, "wavelength": 1.2 }', TypeError);
  }
  const allowedKeys = new Set(['axis', 'displaceAxis', 'amplitude', 'wavelength', 'speed', 'phase', 'time', 'pinStart']);
  for (const key of Object.keys(wave)) {
    if (!allowedKeys.has(key)) {
      throw invalidField(`wave.${key}`, wave[key], `one of ${[...allowedKeys].join(', ')}`);
    }
  }
  const axis = wave.axis ?? 'x';
  if (!WAVE_AXIS_NAMES.includes(axis)) {
    throw invalidField('wave.axis', axis, `one of ${WAVE_AXIS_NAMES.join(', ')}`);
  }
  const defaultDisplace = axis === 'y' ? 'x' : 'y';
  const displaceAxis = wave.displaceAxis ?? defaultDisplace;
  if (!WAVE_AXIS_NAMES.includes(displaceAxis)) {
    throw invalidField('wave.displaceAxis', displaceAxis, `one of ${WAVE_AXIS_NAMES.join(', ')}`);
  }
  const amplitude = finiteInRange(wave.amplitude ?? 0.08, -10, 10, 'wave.amplitude', 0.08);
  const wavelength = finiteInRange(wave.wavelength ?? 1, 0.05, 100, 'wave.wavelength', 1);
  const speed = finiteInRange(wave.speed ?? 1, -50, 50, 'wave.speed', 1);
  const phase = finiteInRange(wave.phase ?? 0, -1e6, 1e6, 'wave.phase', 0);
  const time = finiteInRange(wave.time ?? 0, -1e6, 1e6, 'wave.time', 0);
  const pinStart = wave.pinStart ?? false;
  if (typeof pinStart !== 'boolean') {
    throw invalidField('wave.pinStart', pinStart, 'true or false', TypeError);
  }
  return { axis, displaceAxis, amplitude, wavelength, speed, phase, time, pinStart };
}

function recomputeSmoothNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let offset = 0; offset < indices.length; offset += 3) {
    const first = indices[offset] * 3;
    const second = indices[offset + 1] * 3;
    const third = indices[offset + 2] * 3;
    const edgeAX = positions[second] - positions[first];
    const edgeAY = positions[second + 1] - positions[first + 1];
    const edgeAZ = positions[second + 2] - positions[first + 2];
    const edgeBX = positions[third] - positions[first];
    const edgeBY = positions[third + 1] - positions[first + 1];
    const edgeBZ = positions[third + 2] - positions[first + 2];
    const crossX = edgeAY * edgeBZ - edgeAZ * edgeBY;
    const crossY = edgeAZ * edgeBX - edgeAX * edgeBZ;
    const crossZ = edgeAX * edgeBY - edgeAY * edgeBX;
    for (const base of [first, second, third]) {
      normals[base] += crossX;
      normals[base + 1] += crossY;
      normals[base + 2] += crossZ;
    }
  }
  for (let offset = 0; offset < normals.length; offset += 3) {
    const length = Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]);
    if (length > 1e-8) {
      normals[offset] /= length;
      normals[offset + 1] /= length;
      normals[offset + 2] /= length;
    } else {
      normals[offset] = 0;
      normals[offset + 1] = 1;
      normals[offset + 2] = 0;
    }
  }
  return normals;
}

/** Applies a travelling axis-aligned sine wave to `geometry` and recomputes smooth vertex normals. */
export function applySineWaveDeform(geometry, waveOption, timeOverride = undefined) {
  const wave = normalizeWaveOption(waveOption);
  const effectiveTime = timeOverride === undefined ? wave.time : timeOverride;
  const travelAxis = AXIS_INDEX[wave.axis];
  const displaceAxis = AXIS_INDEX[wave.displaceAxis];
  const vertexCount = geometry.positions.length / 3;
  let minCoord = Infinity;
  let maxCoord = -Infinity;
  if (wave.pinStart) {
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const coord = geometry.positions[vertex * 3 + travelAxis];
      if (coord < minCoord) minCoord = coord;
      if (coord > maxCoord) maxCoord = coord;
    }
  }
  const span = maxCoord > minCoord + 1e-8 ? maxCoord - minCoord : 1;
  const positions = new Float32Array(geometry.positions);
  const frequency = (Math.PI * 2) / wave.wavelength;
  const timeShift = Math.PI * 2 * wave.speed * effectiveTime;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const coord = positions[vertex * 3 + travelAxis];
    const pinWeight = wave.pinStart ? Math.max(0, Math.min(1, (coord - minCoord) / span)) : 1;
    const offset = wave.amplitude * pinWeight * Math.sin(coord * frequency - timeShift + wave.phase);
    positions[vertex * 3 + displaceAxis] += offset;
  }
  const normals = geometry.indices ? recomputeSmoothNormals(positions, geometry.indices) : geometry.normals;
  return { ...geometry, positions, normals };
}

/** Validates a `foliageCard` geometry definition and returns its exact vertex count. */
export function foliageCardVertexEstimate(value) {
  const species = value.species ?? 'maple';
  if (!FOLIAGE_CARD_SPECIES.includes(species)) {
    throw invalidField('species', species, `one of ${FOLIAGE_CARD_SPECIES.join(', ')}`);
  }
  const cards = integerInRange(value.cards ?? 4, 1, MAX_FOLIAGE_CARDS, 'cards', 4);
  finiteInRange(value.width ?? 0.7, 0.05, 20, 'width', 0.7);
  finiteInRange(value.height ?? 0.9, 0.05, 20, 'height', 0.9);
  finiteInRange(value.bend ?? 0.18, -2, 2, 'bend', 0.18);
  integerInRange(value.seed ?? 1, 0, 1_000_000_000, 'seed', 1);
  return cards * VERTICES_PER_FOLIAGE_CARD;
}

/** Generates deterministic arched alpha-cutout branch/foliage cards with [0..1] UVs and canopy normals. */
export function generateFoliageCardGeometry(value) {
  foliageCardVertexEstimate(value);
  const species = value.species ?? 'maple';
  const cards = value.cards ?? 4;
  const width = value.width ?? 0.7;
  const height = value.height ?? 0.9;
  const bend = value.bend ?? 0.18;
  const random = seededUnit((value.seed ?? 1) + FOLIAGE_CARD_SPECIES.indexOf(species) * 97);

  const positions = new Float32Array(cards * VERTICES_PER_FOLIAGE_CARD * 3);
  const normals = new Float32Array(cards * VERTICES_PER_FOLIAGE_CARD * 3);
  const uvs = new Float32Array(cards * VERTICES_PER_FOLIAGE_CARD * 2);
  const indices = new Uint32Array(cards * 18);

  const rows = [0, 0.35, 0.7, 1.0];
  const speciesTilt = species === 'reed' ? 0.14 : species === 'fern' ? 0.55 : species === 'pine' ? 0.34 : 0.42;
  const speciesPinch = species === 'reed' ? 0.45 : species === 'pine' ? 0.65 : 0.85;

  for (let cardIndex = 0; cardIndex < cards; cardIndex += 1) {
    const yaw = (cardIndex / cards) * Math.PI * 2 + (random() - 0.5) * (Math.PI / Math.max(cards, 2)) * 0.6;
    const tilt = speciesTilt + (random() - 0.5) * 0.22;
    const scale = 0.88 + random() * 0.24;
    const cardWidth = width * scale;
    const cardHeight = height * scale;
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const baseVertex = cardIndex * VERTICES_PER_FOLIAGE_CARD;

    for (let rowIndex = 0; rowIndex < 4; rowIndex += 1) {
      const fraction = rows[rowIndex];
      const halfWidth = cardWidth * 0.5 * (1 - (1 - speciesPinch) * fraction * fraction);
      const localY = fraction * cardHeight * Math.cos(tilt) - bend * cardHeight * fraction * fraction * 0.35;
      const localForward = fraction * cardHeight * Math.sin(tilt) + bend * cardHeight * fraction * fraction;
      for (let side = 0; side < 2; side += 1) {
        const across = side === 0 ? -halfWidth : halfWidth;
        const vertex = baseVertex + rowIndex * 2 + side;
        const worldX = across * cosYaw + localForward * sinYaw;
        const worldZ = -across * sinYaw + localForward * cosYaw;
        positions[vertex * 3] = worldX;
        positions[vertex * 3 + 1] = localY;
        positions[vertex * 3 + 2] = worldZ;
        // Soft upward-and-outward canopy normal keeps alpha-cutout sprays softly lit from above.
        const normalX = sinYaw * 0.45 + (side === 0 ? -0.15 : 0.15) * cosYaw;
        const normalY = 0.85;
        const normalZ = cosYaw * 0.45 - (side === 0 ? -0.15 : 0.15) * sinYaw;
        const normalLength = Math.hypot(normalX, normalY, normalZ) || 1;
        normals[vertex * 3] = normalX / normalLength;
        normals[vertex * 3 + 1] = normalY / normalLength;
        normals[vertex * 3 + 2] = normalZ / normalLength;
        uvs[vertex * 2] = side;
        uvs[vertex * 2 + 1] = fraction;
      }
    }

    let indexCursor = cardIndex * 18;
    for (let rowIndex = 0; rowIndex < 3; rowIndex += 1) {
      const bottomLeft = baseVertex + rowIndex * 2;
      const bottomRight = bottomLeft + 1;
      const topLeft = bottomLeft + 2;
      const topRight = bottomLeft + 3;
      indices[indexCursor++] = bottomLeft;
      indices[indexCursor++] = bottomRight;
      indices[indexCursor++] = topRight;
      indices[indexCursor++] = bottomLeft;
      indices[indexCursor++] = topRight;
      indices[indexCursor++] = topLeft;
    }
  }

  return { positions, normals, uvs, indices };
}

/**
 * Procedural alpha-cutout foliage spray sampler for `pattern: { type: 'foliage' }`.
 * Draws a central twig stem with paired radiating leaf clusters/needles and keeps leaf tone on transparent texels
 * so mipmaps never bleed dark borders along alpha-cutout edges.
 */
export function sampleFoliagePattern(u, v, seed, count) {
  const pairCount = Math.max(2, Math.min(24, Math.round(count ?? 8)));
  const stemCurve = Math.sin(v * Math.PI * 1.15 + seed * 0.7) * 0.04;
  const centerDistance = u - (0.5 + stemCurve);
  const absCenter = Math.abs(centerDistance);

  // Central stem tapers from base (v = 0) to tip (v = 0.92).
  const stemHalfWidth = 0.016 * (1 - v * 0.65);
  const inStem = v >= 0.02 && v <= 0.92 && absCenter <= stemHalfWidth;

  let leafCoverage = 0;
  let leafHeight = 0;
  let leafTone = 0.42 + 0.25 * Math.sin(v * Math.PI);

  for (let pair = 0; pair < pairCount; pair += 1) {
    const baseV = 0.10 + (pair / pairCount) * 0.78;
    const envelope = Math.sin(Math.min(1, (baseV - 0.05) / 0.90) * Math.PI);
    const leafLength = (0.14 + 0.24 * envelope) * (0.85 + ((pair * 37 + seed * 13) % 10) * 0.03);
    const leafWidth = (0.045 + 0.055 * envelope) * (pairCount > 12 ? 0.55 : 1.0);
    for (const side of [-1, 1]) {
      const jitterV = side > 0 ? 0.018 : -0.018;
      const anchorV = baseV + jitterV;
      const angle = side * (0.68 + (1 - baseV) * 0.32);
      const dirX = Math.sin(angle);
      const dirY = Math.cos(angle);
      const deltaX = centerDistance;
      const deltaY = v - anchorV;
      const along = deltaX * dirX + deltaY * dirY;
      const across = Math.abs(-deltaX * dirY + deltaY * dirX);
      if (along < 0 || along > leafLength) continue;
      const normalizedAlong = along / leafLength;
      const profile = Math.sin(normalizedAlong * Math.PI) * Math.pow(1 - normalizedAlong * 0.35, 0.5);
      const maxAcross = leafWidth * profile;
      if (across <= maxAcross) {
        const edgeRatio = 1 - across / Math.max(maxAcross, 1e-4);
        leafCoverage = 1;
        leafHeight = Math.max(leafHeight, 0.35 + 0.55 * edgeRatio);
        leafTone = Math.max(leafTone, 0.3 + 0.55 * normalizedAlong + 0.15 * edgeRatio);
      }
    }
  }

  // Terminal tip cluster at top of spray.
  const tipDeltaY = v - 0.88;
  if (tipDeltaY >= -0.02 && tipDeltaY <= 0.10) {
    const tipFraction = (tipDeltaY + 0.02) / 0.12;
    const tipWidth = 0.07 * Math.sin(tipFraction * Math.PI);
    if (absCenter <= tipWidth) {
      leafCoverage = 1;
      leafHeight = Math.max(leafHeight, 0.65 * (1 - absCenter / Math.max(tipWidth, 1e-4)));
      leafTone = Math.max(leafTone, 0.78);
    }
  }

  const alpha = leafCoverage > 0.5 || inStem ? 1 : 0;
  const tone = inStem && leafCoverage < 0.5 ? 0.12 : leafTone;
  return {
    tone,
    height: inStem && leafCoverage < 0.5 ? 0.25 : leafHeight,
    roughness: inStem && leafCoverage < 0.5 ? 0.88 : 0.58,
    metal: 0,
    alpha,
  };
}

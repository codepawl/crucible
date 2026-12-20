// Clay look preset: non-destructive warm matte sculptor's clay override for Rendered views, and exports.
// Authored scene materials stay untouched so GLB and mesh exports always keep the scene's own materials.
import { carryFrameFlush, flushOrderOf, setFlushOrder } from './depth-layer.js';

/** Warm mid-tone sculptor's clay in linear RGB (sRGB ~#948e88) so lit faces stay below bloom threshold with crisp shadow and AO contrast. */
export const CLAY_LOOK_MATERIAL = Object.freeze({
  color: Object.freeze([0.3, 0.275, 0.25]),
  metallic: 0,
  roughness: 0.78,
  clearcoat: 0,
  emission: 0,
  tag: 'surface',
});

const CLAY_LOOK_DOUBLE_SIDED = Object.freeze({ ...CLAY_LOOK_MATERIAL, doubleSided: true });
const CLAY_GLASS_COLOR = Object.freeze([0.42, 0.44, 0.46]);
const VOLUMETRIC_TAGS = new Set(['fire', 'smoke']);

/** Default display transform and subtle crevice AO paired with the Clay look preset. */
export const CLAY_LOOK_VIEW_TRANSFORM = 'agx';
export const CLAY_LOOK_EFFECTS = Object.freeze({ ambientOcclusion: 0.45, ambientOcclusionRadius: 0.6 });

/** Effects patch when applying the Clay look preset: lifts AO to a soft floor without lowering stronger user AO. */
export function clayEffectsFor(effects = {}) {
  const currentAo = Number.isFinite(effects?.ambientOcclusion) ? effects.ambientOcclusion : 0;
  return {
    ambientOcclusion: Math.max(currentAo, CLAY_LOOK_EFFECTS.ambientOcclusion),
    ambientOcclusionRadius: currentAo > 0 && Number.isFinite(effects?.ambientOcclusionRadius)
      ? effects.ambientOcclusionRadius
      : CLAY_LOOK_EFFECTS.ambientOcclusionRadius,
  };
}

/**
 * Returns the clay stand-in material for a source material. Opaque surfaces take warm matte clay (keeping doubleSided),
 * blended transparent glass and water keep a neutral frosted translucency so windows still admit light, and fire/smoke
 * volumetric cards pass through unchanged.
 */
export function clayMaterialFor(material) {
  if (!material || typeof material !== 'object') return CLAY_LOOK_MATERIAL;
  if (VOLUMETRIC_TAGS.has(material.tag)) return material;
  const opacity = material.opacity ?? 1;
  if ((material.alphaMode === 'blend' && opacity < 0.99) || material.tag === 'water') {
    return Object.freeze({
      color: CLAY_GLASS_COLOR,
      metallic: 0,
      roughness: 0.16,
      clearcoat: 0,
      emission: 0,
      tag: 'surface',
      alphaMode: 'blend',
      opacity: material.tag === 'water' && opacity >= 0.99 ? 0.35 : opacity,
      doubleSided: Boolean(material.doubleSided),
    });
  }
  return material.doubleSided ? CLAY_LOOK_DOUBLE_SIDED : CLAY_LOOK_MATERIAL;
}

const clayStandIns = new WeakMap();

function clayMaterialReader(part) {
  let source = undefined;
  let clay = CLAY_LOOK_MATERIAL;
  return () => {
    if (part.material !== source) {
      source = part.material;
      clay = clayMaterialFor(source);
    }
    return clay;
  };
}

/**
 * Returns clay stand-in parts when `enabled` is true, or `parts` unchanged otherwise. Each stand-in is created once per
 * part and cached by identity so renderer `updateParts` keeps matching parts while reading live transforms and geometry.
 */
export function clayPartsFor(parts, enabled) {
  if (!enabled || !Array.isArray(parts)) return parts;
  const result = parts.map(part => {
    let standIn = clayStandIns.get(part);
    if (!standIn) {
      standIn = Object.create(part, { material: { get: clayMaterialReader(part) } });
      clayStandIns.set(part, standIn);
    }
    setFlushOrder(standIn, flushOrderOf(part));
    return standIn;
  });
  return carryFrameFlush(parts, result);
}

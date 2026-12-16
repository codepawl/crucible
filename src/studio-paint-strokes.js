// Texture paint strokes dragged in the viewport (#3875): each drag becomes one stroke of a `paint` node (paint-map.js)
// that feeds the object's base colour, written through the scene's operations so it is one undo step, saved with the
// recipe and baked into the exported texture. The node keeps its strokes in the object's own space, so the paint moves
// with the object.
import { mat4 } from 'gl-matrix';
import { PAINT_LIMITS } from './paint-map.js';
import { PAINT_SYMMETRY_AXES } from './paint-stroke-modes.js';
import { linearToSrgbByte } from './material-texture-kit.js';
import { ownsPart } from './studio-selection-box.js';
import { rayTriangleDistance, transformPoint } from './studio-sculpt-mode.js';
import { planVertexPaintStroke } from './studio-vertex-paint-strokes.js';
import { planUnwrapForStroke } from './studio-paint-auto-unwrap.js';

export const PAINT_PATTERN_RESOLUTION = 512;
const POINT_PRECISION = 10000;
const MIN_POINT_SPACING_RATIO = 0.25;
const HARDNESS_BY_FALLOFF = Object.freeze({ smooth: 0.5, sharp: 0.75, step: 1, sphere: 0.25, root: 0.25 });
const DEFAULT_HARDNESS = 0.5;

/** The hardness a brush falloff is stored as, so the panel can show exactly what the node will hold. */
export function hardnessOfFalloff(falloff) {
  return HARDNESS_BY_FALLOFF[falloff] ?? DEFAULT_HARDNESS;
}

function roundTo(value, precision) {
  return Math.round(value * precision) / precision;
}

function roundDirection(direction) {
  if (!Array.isArray(direction) || direction.length !== 3) return null;
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (!Number.isFinite(length) || length <= 1e-6) return null;
  return direction.map(component => roundTo(component / length, POINT_PRECISION));
}

/** The stroke record a brush and the points of one drag are stored as. */
export function strokeFromBrush(points, { radius, strength, falloff, color, blend, symmetry, projection, direction }) {
  const modes = {};
  if (blend && blend !== 'normal') modes.blend = blend;
  const axes = PAINT_SYMMETRY_AXES.filter(axis => symmetry?.includes(axis));
  if (axes.length > 0) modes.symmetry = axes;
  if (projection === 'surface' || projection === 'camera') {
    const unitDirection = roundDirection(direction);
    if (unitDirection) {
      modes.projection = projection;
      modes.direction = unitDirection;
    }
  }
  return {
    points: points.map(point => point.map(coordinate => roundTo(coordinate, POINT_PRECISION))),
    radius: Math.max(0.01, roundTo(radius, 100)),
    strength: Math.min(1, Math.max(0, roundTo(strength, 100))),
    hardness: hardnessOfFalloff(falloff),
    color,
    ...modes,
  };
}

// A blend mode needs the colour under the stroke, so the paint node is told the plain colour it sits over (the node bakes
// it into the stroke colour). Strokes that are all normal keep the node as it always was.
function paintBaseHex(base, strokes) {
  const blends = strokes.some(stroke => stroke.blend && stroke.blend !== 'normal');
  const plain = Array.isArray(base) && base.length === 3 && base.every(Number.isFinite);
  if (!blends || !plain) return {};
  return { base: `#${base.map(channel => linearToSrgbByte(channel).toString(16).padStart(2, '0')).join('')}` };
}

function paintLayer(base, strokes) {
  return {
    layer: {
      base,
      top: { paint: { strokes, output: 'color', ...paintBaseHex(base, strokes) } },
      mask: { paint: { strokes, output: 'mask' } },
      edge: 0.5,
      softness: 0.5,
    },
  };
}

function strokesOf(colorNode) {
  const strokes = colorNode?.layer?.top?.paint?.strokes;
  const sameStrokes = JSON.stringify(strokes) === JSON.stringify(colorNode?.layer?.mask?.paint?.strokes);
  return Array.isArray(strokes) && sameStrokes ? strokes : null;
}

/** The strokes of the paint node feeding a node's base colour, as the stroke tool writes them. */
export function paintStrokesOf(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const material = recipe.materials.find(candidate => candidate.id === node?.material);
  return strokesOf(material?.pattern?.graph?.color) ?? [];
}

function refusal(message) {
  return { ok: false, message };
}

function unsupportedMaterial(material) {
  if (material.map || material.colorMap || material.text || material.pattern?.layers) return 'an image, text or layered pattern';
  if (material.pattern && material.pattern.type !== 'graph') return `a ${material.pattern.type} pattern`;
  if (material.pattern && material.pattern.mapping !== 'uv') return 'a pattern that is not mapped by UV';
  return null;
}

function nextPattern(material, stroke) {
  const existing = material.pattern;
  const previous = existing ? strokesOf(existing.graph.color) : null;
  if (previous) return { pattern: { ...existing, graph: { ...existing.graph, color: paintLayer(existing.graph.color.layer.base, [...previous, stroke]) } } };
  const existingColor = existing?.graph?.color;
  const graph = { ...(existing?.graph ?? {}), color: paintLayer(existingColor ?? material.color, [stroke]) };
  const pattern = { ...(existing ?? { type: 'graph', resolution: PAINT_PATTERN_RESOLUTION }), mapping: 'uv', graph };
  // The layer's base is the colour the object showed (the pattern's own colour, or else the material tint), so the tint
  // steps aside either way: kept, it would multiply the base and the picked colour a second time.
  return { pattern, color: [1, 1, 1] };
}

function tintsPatternColor(material) {
  const tint = material.color ?? [1, 1, 1];
  return Boolean(material.pattern?.graph?.color) && tint.some(channel => channel !== 1);
}

function uniqueMaterialId(recipe, baseId) {
  const taken = new Set(recipe.materials.map(material => material.id));
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${baseId}-paint${suffix > 1 ? suffix : ''}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The scene operations that add one stroke to the paint node of a node's material, or `{ ok: false, message }` saying what
 * to do instead. A material several nodes share is copied first, so painting one object leaves the others as they were.
 */
export function planPaintStroke(recipe, nodeId, stroke, { hasUvs }) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const material = recipe.materials.find(candidate => candidate.id === node?.material);
  if (!node || !material) return refusal('Select an object with a material to paint on.');
  if (!hasUvs) return refusal('This object has no UVs, so a stroke has nowhere to be saved. Add UVs first (UV tab, or a uv_project edit), then paint again.');
  const unsupported = unsupportedMaterial(material);
  if (unsupported) return refusal(`This material uses ${unsupported}, which paint strokes cannot go into. Give the object a plain or graph material, then paint again.`);
  const strokeCount = (material.pattern ? strokesOf(material.pattern.graph.color) : null)?.length ?? 0;
  if (strokeCount >= PAINT_LIMITS.maxStrokes) {
    return refusal(`This object holds ${PAINT_LIMITS.maxStrokes} paint strokes, the most one paint node takes, so this stroke was not added. Undo a stroke to make room.`);
  }
  if (strokeCount === 0 && tintsPatternColor(material)) {
    return refusal('This material multiplies its pattern colour by a tint, which a stroke cannot keep unchanged. Set the material colour to white, then paint again.');
  }
  const change = nextPattern(material, stroke);
  const sharers = recipe.nodes.filter(candidate => candidate.material === material.id);
  if (sharers.length < 2) return { ok: true, strokeCount: strokeCount + 1, operations: [{ type: 'set-material', id: material.id, ...change }] };
  const copyId = uniqueMaterialId(recipe, material.id);
  const { id: _id, ...fields } = material;
  return {
    ok: true,
    strokeCount: strokeCount + 1,
    operations: [{ type: 'add-material', material: { ...fields, ...change, id: copyId } }, { type: 'set-node', id: nodeId, material: copyId }],
  };
}

// An object with no UVs is unwrapped in the same change as its first stroke, so it paints at once and one undo undoes both.
function planTextureStroke(recipe, drag, stroke) {
  const withUvs = planPaintStroke(recipe, drag.nodeId, stroke, { hasUvs: true });
  if (drag.hasUvs) return withUvs;
  return planUnwrapForStroke(recipe, drag.nodeId, withUvs, { triangleCount: drag.triangleCount });
}

/** Thins a drag to at most `maxPoints` points by dropping every other one and widening the spacing, so a long drag still fits. */
export function addDragPoint(drag, point, radius) {
  const last = drag.points.at(-1);
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < drag.spacing * radius * MIN_POINT_SPACING_RATIO) return;
  drag.points.push(point);
  if (drag.points.length <= PAINT_LIMITS.maxPoints) return;
  drag.points = drag.points.filter((_, index) => index % 2 === 0 || index === drag.points.length - 1);
  drag.spacing *= 2;
}

function localRayOf(controller, inverseMatrix, pixelX, pixelY) {
  const world = controller.screenRay?.(pixelX, pixelY);
  if (!world) return null;
  const origin = transformPoint(inverseMatrix, ...world.origin);
  const tip = transformPoint(inverseMatrix, ...world.origin.map((value, axis) => value + world.direction[axis]));
  const delta = tip.map((value, axis) => value - origin[axis]);
  const length = Math.hypot(...delta);
  return length > 1e-12 ? { origin, direction: delta.map(value => value / length) } : null;
}

function surfacePoint(ray, geometry) {
  const { positions, indices } = geometry;
  const vertexCount = indices ? indices.length : Math.floor(positions.length / 3);
  const at = index => [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
  let nearest = Infinity;
  for (let offset = 0; offset + 2 < vertexCount; offset += 3) {
    const corners = [0, 1, 2].map(corner => at(indices ? indices[offset + corner] : offset + corner));
    const distance = rayTriangleDistance(ray.origin, ray.direction, ...corners);
    if (distance !== null && distance < nearest) nearest = distance;
  }
  return Number.isFinite(nearest) ? ray.origin.map((value, axis) => value + ray.direction[axis] * nearest) : null;
}

/**
 * Turns pointer drags over the selected object into paint strokes. `begin`, `move` and `end` take viewport pixels; `begin`
 * returns false when the pointer is not over the object, so the click falls through to selection and the camera.
 */
export function createViewportPaint({ controller, getBrush, isEnabled, announce, getTarget = () => 'texture' }) {
  let drag = null;

  function hitOf(pixelX, pixelY) {
    const nodeId = controller.selectedNodeId;
    const part = paintablePart(controller.scene?.parts ?? [], nodeId);
    if (!part?.geometry?.positions) return null;
    const ray = localRayOf(controller, (mat4.invert(mat4.create(), part.matrix) ?? mat4.create()), pixelX, pixelY);
    const point = ray ? surfacePoint(ray, part.geometry) : null;
    if (!point) return null;
    return { nodeId, part, point, direction: [-ray.direction[0], -ray.direction[1], -ray.direction[2]] };
  }

  function begin(pixelX, pixelY) {
    if (!isEnabled()) return false;
    const unpaintable = whyUnpaintable(controller.scene?.parts ?? [], controller.selectedNodeId);
    if (unpaintable) {
      announce(unpaintable);
      return false;
    }
    const hit = hitOf(pixelX, pixelY);
    if (!hit) return false;
    const { positions, indices } = hit.part.geometry;
    const triangleCount = Math.floor((indices ? indices.length : positions.length / 3) / 3);
    drag = {
      nodeId: hit.nodeId,
      hasUvs: Boolean(hit.part.geometry.uvs),
      triangleCount,
      target: getTarget(),
      direction: hit.direction,
      points: [],
      spacing: 1,
    };
    addDragPoint(drag, hit.point, getBrush().radius);
    return true;
  }

  function move(pixelX, pixelY) {
    if (!drag) return;
    const hit = hitOf(pixelX, pixelY);
    if (hit?.nodeId === drag.nodeId) addDragPoint(drag, hit.point, getBrush().radius);
  }

  function end() {
    if (!drag) return null;
    const finished = drag;
    drag = null;
    if (!isEnabled()) return null;
    const stroke = strokeFromBrush(finished.points, { ...getBrush(), direction: finished.direction });
    const vertexTarget = finished.target === 'vertex';
    const recipe = controller.exportRecipe();
    const plan = vertexTarget
      ? planVertexPaintStroke(recipe, finished.nodeId, stroke)
      : planTextureStroke(recipe, finished, stroke);
    if (!plan.ok) {
      announce(plan.message);
      return plan;
    }
    try {
      controller.applyImportOperations(plan.operations, { detail: { kind: vertexTarget ? 'topology' : 'material', nodeId: finished.nodeId } });
    } catch (error) {
      // The scene refuses a paint node whose texel work is over its budget (more strokes at a high resolution); say so instead of failing silently.
      announce(`This stroke was not added: ${error.message}`);
      return { ok: false, message: error.message };
    }
    const painted = vertexTarget ? `Painted vertex color stroke ${plan.strokeCount}` : `Painted stroke ${plan.strokeCount} of ${PAINT_LIMITS.maxStrokes}`;
    announce(plan.unwrapped ? `Unwrapped ${plan.unwrapped} so it can be painted. ${painted}` : painted, finished.nodeId);
    return plan;
  }

  // Nothing is committed and the pointer capture goes back to the viewport.
  function cancel() {
    const release = drag?.release;
    drag = null;
    release?.();
  }

  function onRelease(release) {
    if (drag) drag.release = release;
  }

  return { begin, move, end, cancel, onRelease, get dragging() { return drag !== null; } };
}

// The part a stroke is saved for: one whole mesh named for the node. The ray and the stored points use that part's own mesh,
// the same one the paint map is baked from; a part the renderer deforms or splits would not show the stroke where it was dragged.
function ownedParts(parts, nodeId) {
  return parts.filter(part => ownsPart(new Set([nodeId]), part));
}

function whyUnpaintable(parts, nodeId) {
  const owned = ownedParts(parts, nodeId);
  if (owned.length === 0) return null;
  const [part] = owned;
  if (owned.length > 1 || part.name !== nodeId || part.materialSlot !== undefined) return 'This object draws as several parts, so a stroke cannot tell which one to paint. Paint an object with one mesh and one material.';
  if (part.skin || part.morph) return 'This object is deformed by a skin or shape keys, so a stroke dragged on the posed mesh would land elsewhere. Paint it before it is rigged.';
  return null;
}

function paintablePart(parts, nodeId) {
  return whyUnpaintable(parts, nodeId) ? null : ownedParts(parts, nodeId)[0];
}

/** Listens on the viewport for left drags and hands them to `paint`; a drag that misses the object is left to the viewport. */
export function attachViewportPaint({ viewport, paint, onChange = () => {} }) {
  const local = event => {
    const bounds = viewport.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  };
  const claim = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onDown = event => {
    if ((event.button ?? 0) !== 0 || event.altKey || event.ctrlKey || event.metaKey || !paint.begin(...local(event))) return;
    claim(event);
    viewport.setPointerCapture?.(event.pointerId);
    paint.onRelease(() => viewport.releasePointerCapture?.(event.pointerId));
  };
  const cancelDrag = () => {
    if (!paint.dragging) return;
    paint.cancel();
    onChange();
  };
  const onKeyDown = event => {
    if (event.key === 'Escape') cancelDrag();
  };
  const onMove = event => {
    if (!paint.dragging) return;
    claim(event);
    paint.move(...local(event));
  };
  const onUp = event => {
    if (!paint.dragging) return;
    claim(event);
    viewport.releasePointerCapture?.(event.pointerId);
    if (event.type === 'pointercancel') paint.cancel();
    else paint.end();
    onChange();
  };
  viewport.addEventListener('pointerdown', onDown, true);
  viewport.addEventListener('pointermove', onMove, true);
  viewport.addEventListener('pointerup', onUp, true);
  viewport.addEventListener('pointercancel', onUp, true);
  viewport.addEventListener('lostpointercapture', cancelDrag, true);
  const candidateView = viewport.ownerDocument?.defaultView;
  const view = typeof candidateView?.addEventListener === 'function' ? candidateView : null;
  view?.addEventListener('keydown', onKeyDown, true);
  view?.addEventListener('blur', cancelDrag);
  return () => {
    cancelDrag();
    viewport.removeEventListener('lostpointercapture', cancelDrag, true);
    view?.removeEventListener('keydown', onKeyDown, true);
    view?.removeEventListener('blur', cancelDrag);
    viewport.removeEventListener('pointerdown', onDown, true);
    viewport.removeEventListener('pointermove', onMove, true);
    viewport.removeEventListener('pointerup', onUp, true);
    viewport.removeEventListener('pointercancel', onUp, true);
  };
}

// Sculpt mask expansion, cavity/color masking, extract/slice, and whole-mesh filter tools for Studio Sculpt mode (#4170).
// Every operation runs through the existing recipe edit log (`sculpt`, `separate-faces`, `add-geometry` + `add-node`) as one undo step.
import { MAX_FILTER_ITERATIONS, SCULPT_FILTER_NAMES } from './sculpt-filters.js';
import { MAX_MASK_ITERATIONS } from './sculpt-mask-ops.js';
import { expandMask, maskByCavity, maskByColor } from './sculpt-mask-select.js';
import { wholeMeshCoverage } from './studio-sculpt-assist.js';

export const SCULPT_FILTER_LABELS = Object.freeze({
  smooth: 'Smooth',
  inflate: 'Inflate',
  relax: 'Relax',
  sharpen: 'Sharpen',
  enhance: 'Enhance',
});

export const DEFAULT_FILTER_STRENGTH = 0.5;
export const DEFAULT_FILTER_ITERATIONS = 2;
export const DEFAULT_MASK_STEPS = 2;
export const DEFAULT_CAVITY_FACTOR = 2;
export const DEFAULT_EXTRACT_THICKNESS = 0.05;
const MASK_THRESHOLD = 0.5;

function clampNumber(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function roundTo(value, scale = 1000) {
  return Math.round(value * scale) / scale;
}

/** Faces where at least one corner (`any`) or every corner (`all`) has `mask >= threshold`. */
export function maskedFacesOf(mesh, mask, { threshold = MASK_THRESHOLD, requireAllCorners = false } = {}) {
  const faces = [];
  for (let face = 0; face < mesh.faceCount; face += 1) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let matched = requireAllCorners;
    for (let corner = start; corner < end; corner += 1) {
      const masked = (mask[mesh.cornerVertices[corner]] ?? 0) >= threshold;
      if (requireAllCorners && !masked) {
        matched = false;
        break;
      }
      if (!requireAllCorners && masked) {
        matched = true;
        break;
      }
    }
    if (matched) faces.push(face);
  }
  return faces;
}

/** Vertex indices whose current point `mask` is at or above `threshold`. */
export function maskedSeedVertices(mesh, threshold = MASK_THRESHOLD) {
  const data = mesh.attributes.point?.mask?.data;
  if (!data) return [];
  const seeds = [];
  for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
    if (data[vertex] >= threshold) seeds.push(vertex);
  }
  return seeds;
}

/** Builds the two-edit sculpt batch (clear + masked faces stroke) that writes a computed mask cleanly into the recipe log. */
export function maskReplacementEdits(mesh, faces) {
  const coverage = wholeMeshCoverage(mesh);
  return [
    {
      op: 'sculpt',
      strokes: [{ type: 'mask', center: coverage.center, radius: coverage.radius, strength: -1, falloff: 'constant' }],
    },
    {
      op: 'sculpt',
      select: { faces },
      strokes: [{ type: 'mask', center: coverage.center, radius: coverage.radius, strength: 1, falloff: 'constant' }],
    },
  ];
}

/** Creates the stateful command controller for Sculpt mask operations and whole-mesh filters. */
export function createSculptMaskFilters({
  getState,
  readyForMeshCommand,
  runAtomicEdits,
  controller,
  announce,
  refresh,
  setWritingOwnEntry,
  getSurfaceColor = () => [1, 0, 0],
}) {
  let filterStrength = DEFAULT_FILTER_STRENGTH;
  let filterIterations = DEFAULT_FILTER_ITERATIONS;
  let filterUseMask = true;
  let maskSteps = DEFAULT_MASK_STEPS;
  let cavityFactor = DEFAULT_CAVITY_FACTOR;

  function setFilterStrength(value) {
    if (!Number.isFinite(value)) throw new TypeError('Filter strength must be a finite number.');
    filterStrength = roundTo(clampNumber(value, -1, 1), 100);
    return filterStrength;
  }

  function setFilterIterations(value) {
    if (!Number.isFinite(value)) throw new TypeError('Filter passes must be a whole number.');
    filterIterations = Math.round(clampNumber(value, 1, MAX_FILTER_ITERATIONS));
    return filterIterations;
  }

  function setFilterUseMask(value) {
    filterUseMask = Boolean(value);
    return filterUseMask;
  }

  function setMaskSteps(value) {
    if (!Number.isFinite(value)) throw new TypeError('Mask steps must be a whole number.');
    maskSteps = Math.round(clampNumber(value, 1, MAX_MASK_ITERATIONS));
    return maskSteps;
  }

  function setCavityFactor(value) {
    if (!Number.isFinite(value)) throw new TypeError('Cavity factor must be a finite number.');
    cavityFactor = roundTo(clampNumber(value, 0.1, 50), 100);
    return cavityFactor;
  }

  function applyFilter(filterName, overrides = {}) {
    if (!SCULPT_FILTER_NAMES.includes(filterName)) {
      throw new RangeError(`Unknown sculpt filter "${String(filterName)}". Use one of ${SCULPT_FILTER_NAMES.join(', ')}.`);
    }
    const blocked = readyForMeshCommand(`applying the ${filterName} filter`);
    if (blocked) return blocked;
    const rawStrength = overrides.strength ?? filterStrength;
    const minimumStrength = filterName === 'inflate' ? -1 : 0;
    const clampedStrength = roundTo(clampNumber(rawStrength, minimumStrength, 1), 1000);
    const iterations = Math.round(clampNumber(overrides.iterations ?? filterIterations, 1, MAX_FILTER_ITERATIONS));
    const useMask = overrides.useMask ?? filterUseMask;
    const edit = {
      op: 'sculpt',
      strokes: [{ filter: filterName, strength: clampedStrength, iterations, useMask }],
    };
    return runAtomicEdits([edit], `Applied ${SCULPT_FILTER_LABELS[filterName]} filter (${iterations} ${iterations === 1 ? 'pass' : 'passes'})`, { filter: filterName });
  }

  function runMaskOp(filterName, label, extra = {}) {
    const blocked = readyForMeshCommand(label.toLowerCase());
    if (blocked) return blocked;
    const iterations = Math.round(clampNumber(extra.iterations ?? maskSteps, 1, MAX_MASK_ITERATIONS));
    const entry = filterName === 'sharpen_mask'
      ? { filter: filterName, iterations, strength: clampNumber(extra.strength ?? 0.5, 0.05, 1) }
      : { filter: filterName, iterations };
    return runAtomicEdits([{ op: 'sculpt', strokes: [entry] }], label, { filter: filterName });
  }

  function growMask(iterations = maskSteps) {
    return runMaskOp('grow_mask', `Grew sculpt mask (${iterations} ${iterations === 1 ? 'step' : 'steps'})`, { iterations });
  }

  function shrinkMask(iterations = maskSteps) {
    return runMaskOp('shrink_mask', `Shrank sculpt mask (${iterations} ${iterations === 1 ? 'step' : 'steps'})`, { iterations });
  }

  function sharpenMask(iterations = maskSteps, strength = 0.5) {
    return runMaskOp('sharpen_mask', 'Sharpened sculpt mask', { iterations, strength });
  }

  function commitComputedMask(mask, label, emptyMessage) {
    const state = getState();
    const faces = maskedFacesOf(state.mesh, mask, { threshold: MASK_THRESHOLD, requireAllCorners: false });
    if (faces.length === 0) {
      announce(emptyMessage);
      return { ok: false, message: emptyMessage };
    }
    return runAtomicEdits(maskReplacementEdits(state.mesh, faces), `${label} (${faces.length} ${faces.length === 1 ? 'face' : 'faces'})`, { faceCount: faces.length });
  }

  function expandCurrentMask(steps = maskSteps) {
    const blocked = readyForMeshCommand('expanding the mask');
    if (blocked) return blocked;
    const state = getState();
    const seeds = maskedSeedVertices(state.mesh);
    if (seeds.length === 0) {
      const message = 'Paint or create a mask first before expanding.';
      announce(message);
      return { ok: false, message };
    }
    const clampedSteps = Math.round(clampNumber(steps, 1, MAX_MASK_ITERATIONS));
    const { mask } = expandMask(state.mesh, { seeds, steps: clampedSteps });
    return commitComputedMask(mask, `Expanded sculpt mask by ${clampedSteps} ${clampedSteps === 1 ? 'step' : 'steps'}`, 'No vertices were reached by expand mask.');
  }

  function applyMaskByCavity(factor = cavityFactor, invert = false) {
    const blocked = readyForMeshCommand('masking by cavity');
    if (blocked) return blocked;
    const state = getState();
    const clampedFactor = clampNumber(factor, 0.1, 50);
    const { mask } = maskByCavity(state.mesh, { factor: clampedFactor, invert: Boolean(invert) });
    return commitComputedMask(mask, 'Masked cavities', 'No cavity vertices matched; raise Cavity factor or sculpt detail first.');
  }

  function applyMaskByColor(color = getSurfaceColor(), threshold = 0.25) {
    const blocked = readyForMeshCommand('masking by color');
    if (blocked) return blocked;
    const state = getState();
    try {
      const { mask } = maskByColor(state.mesh, { color, threshold });
      return commitComputedMask(mask, 'Masked matching vertex color', 'No vertices matched the active color within threshold.');
    } catch (error) {
      const message = error?.message ?? String(error);
      announce(message);
      return { ok: false, message };
    }
  }

  function uniqueNodeId(base) {
    const takenIds = new Set(controller.exportRecipe().nodes.map(node => node.id));
    let candidate = base;
    for (let suffix = 2; takenIds.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
    return candidate;
  }

  function uniqueGeometryId(base) {
    const takenIds = new Set((controller.exportRecipe().geometries ?? []).map(geometry => geometry.id));
    let candidate = base;
    for (let suffix = 2; takenIds.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
    return candidate;
  }

  function sliceMaskedPart() {
    const blocked = readyForMeshCommand('slicing the masked region');
    if (blocked) return blocked;
    const state = getState();
    const maskData = state.mesh.attributes.point?.mask?.data;
    if (!maskData) {
      const message = 'Paint a mask first before slicing.';
      announce(message);
      return { ok: false, message };
    }
    const faces = maskedFacesOf(state.mesh, maskData, { threshold: MASK_THRESHOLD, requireAllCorners: true });
    if (faces.length === 0) {
      const message = 'No whole face is masked; paint a larger region before slicing.';
      announce(message);
      return { ok: false, message };
    }
    if (faces.length >= state.mesh.faceCount) {
      const message = 'Cannot slice every face; leave at least one unmasked face behind.';
      announce(message);
      return { ok: false, message };
    }
    const partId = uniqueNodeId(`${state.nodeId}-slice`);
    setWritingOwnEntry(true);
    try {
      controller.applyImportOperations(
        [{ type: 'separate-faces', node: state.nodeId, faces, id: partId }],
        { detail: { kind: 'topology', nodeId: state.nodeId } },
      );
    } catch (error) {
      const message = error?.message ?? String(error);
      announce(message);
      return { ok: false, message };
    } finally {
      setWritingOwnEntry(false);
      refresh();
    }
    announce(`Sliced ${faces.length} masked ${faces.length === 1 ? 'face' : 'faces'} into ${partId}`);
    return { ok: true, id: partId, faceCount: faces.length };
  }

  function extractMaskedShell(thickness = DEFAULT_EXTRACT_THICKNESS) {
    const blocked = readyForMeshCommand('extracting the masked shell');
    if (blocked) return blocked;
    const state = getState();
    const maskData = state.mesh.attributes.point?.mask?.data;
    if (!maskData) {
      const message = 'Paint a mask first before extracting.';
      announce(message);
      return { ok: false, message };
    }
    const faces = maskedFacesOf(state.mesh, maskData, { threshold: MASK_THRESHOLD, requireAllCorners: true });
    if (faces.length === 0) {
      const message = 'No whole face is masked; paint a larger region before extracting.';
      announce(message);
      return { ok: false, message };
    }
    const recipe = controller.exportRecipe();
    const sourceNode = recipe.nodes.find(node => node.id === state.nodeId);
    const sourceGeometry = recipe.geometries?.find(geometry => geometry.id === state.geometryId);
    if (!sourceNode || !sourceGeometry || sourceGeometry.type !== 'mesh') {
      const message = 'Cannot extract from this geometry.';
      announce(message);
      return { ok: false, message };
    }
    const droppedFaces = [];
    const keptSet = new Set(faces);
    for (let face = 0; face < state.mesh.faceCount; face += 1) {
      if (!keptSet.has(face)) droppedFaces.push(face);
    }
    const nextGeometryId = uniqueGeometryId(`${state.geometryId}-extract`);
    const nextNodeId = uniqueNodeId(`${state.nodeId}-extract`);
    const nextEdits = [...(sourceGeometry.edits ?? [])];
    if (droppedFaces.length > 0) {
      nextEdits.push({ op: 'delete', select: { faces: droppedFaces } });
    }
    const clampedThickness = roundTo(clampNumber(thickness, 0.005, 10), 1000);
    const extractedGeometry = {
      ...structuredClone(sourceGeometry),
      id: nextGeometryId,
      edits: nextEdits,
      stack: [...(sourceGeometry.stack ?? []), { op: 'solidify', thickness: clampedThickness, offset: 1, evenThickness: true }],
    };
    const extractedNode = {
      ...structuredClone(sourceNode),
      id: nextNodeId,
      geometry: nextGeometryId,
      label: `${sourceNode.label ?? sourceNode.id} Extract`,
    };
    setWritingOwnEntry(true);
    try {
      controller.applyImportOperations(
        [
          { type: 'add-geometry', geometry: extractedGeometry },
          { type: 'add-node', node: extractedNode },
        ],
        { detail: { kind: 'topology', nodeId: state.nodeId } },
      );
    } catch (error) {
      const message = error?.message ?? String(error);
      announce(message);
      return { ok: false, message };
    } finally {
      setWritingOwnEntry(false);
      refresh();
    }
    announce(`Extracted ${faces.length} masked ${faces.length === 1 ? 'face' : 'faces'} into ${nextNodeId}`);
    return { ok: true, id: nextNodeId, geometryId: nextGeometryId, faceCount: faces.length };
  }

  return Object.freeze({
    get filterStrength() { return filterStrength; },
    get filterIterations() { return filterIterations; },
    get filterUseMask() { return filterUseMask; },
    get maskSteps() { return maskSteps; },
    get cavityFactor() { return cavityFactor; },
    setFilterStrength,
    setFilterIterations,
    setFilterUseMask,
    setMaskSteps,
    setCavityFactor,
    applyFilter,
    growMask,
    shrinkMask,
    sharpenMask,
    expandCurrentMask,
    applyMaskByCavity,
    applyMaskByColor,
    extractMaskedShell,
    sliceMaskedPart,
  });
}

/** Builds the Sculpt panel rows for the expanded Mask section and the new Filters section. */
export function createSculptMaskFilterControls({
  documentReference,
  maskFilters,
  onUpdate,
  actionButton,
  actionRow,
  numberField,
  valueLine,
}) {
  const stepsField = numberField('Steps', 'sculptMaskSteps', {
    type: 'number', min: '1', max: String(MAX_MASK_ITERATIONS), step: '1', value: String(maskFilters.maskSteps), 'aria-label': 'Mask operation steps',
  }, value => maskFilters.setMaskSteps(value));
  const cavityField = numberField('Cavity', 'sculptCavityFactor', {
    type: 'number', min: '0.1', max: '50', step: '0.25', value: String(maskFilters.cavityFactor), 'aria-label': 'Cavity mask factor',
  }, value => maskFilters.setCavityFactor(value));

  const maskExtraRows = [
    stepsField.label,
    actionRow('Grow', actionButton('Grow Mask', 'sculptMaskGrow', () => maskFilters.growMask())),
    actionRow('Shrink', actionButton('Shrink Mask', 'sculptMaskShrink', () => maskFilters.shrinkMask())),
    actionRow('Sharpen', actionButton('Sharpen Mask', 'sculptMaskSharpen', () => maskFilters.sharpenMask())),
    actionRow('Expand', actionButton('Expand Mask', 'sculptMaskExpand', () => maskFilters.expandCurrentMask())),
    cavityField.label,
    actionRow('By cavity', actionButton('Mask by Cavity', 'sculptMaskCavity', () => maskFilters.applyMaskByCavity())),
    actionRow('By color', actionButton('Mask by Color', 'sculptMaskColor', () => maskFilters.applyMaskByColor())),
    actionRow('Extract', actionButton('Extract Masked Shell', 'sculptMaskExtract', () => maskFilters.extractMaskedShell())),
    actionRow('Slice', actionButton('Slice Masked Part', 'sculptMaskSlice', () => maskFilters.sliceMaskedPart())),
  ];

  const strengthField = numberField('Strength', 'sculptFilterStrength', {
    type: 'number', min: '-1', max: '1', step: '0.05', value: String(maskFilters.filterStrength), 'aria-label': 'Sculpt filter strength',
  }, value => maskFilters.setFilterStrength(value));
  const passesField = numberField('Passes', 'sculptFilterIterations', {
    type: 'number', min: '1', max: String(MAX_FILTER_ITERATIONS), step: '1', value: String(maskFilters.filterIterations), 'aria-label': 'Sculpt filter passes',
  }, value => maskFilters.setFilterIterations(value));
  const useMaskInput = documentReference.createElement('input');
  useMaskInput.type = 'checkbox';
  useMaskInput.checked = maskFilters.filterUseMask;
  useMaskInput.dataset.sculptFilterUseMask = 'true';
  useMaskInput.setAttribute('aria-label', 'Respect sculpt mask in filters');
  useMaskInput.addEventListener('change', () => {
    maskFilters.setFilterUseMask(useMaskInput.checked);
    onUpdate();
  });
  const useMaskRow = valueLine(documentReference, 'Use mask', useMaskInput);

  const filterRows = [
    strengthField.label,
    passesField.label,
    useMaskRow,
    ...SCULPT_FILTER_NAMES.map(name => {
      const label = SCULPT_FILTER_LABELS[name];
      const button = documentReference.createElement('button');
      button.type = 'button';
      button.className = 'crucible-studio-sculpt-chip';
      button.textContent = 'Apply';
      button.dataset.sculptFilter = name;
      button.setAttribute('aria-label', `Apply ${label} sculpt filter`);
      button.addEventListener('click', () => {
        maskFilters.applyFilter(name);
        onUpdate();
      });
      return actionRow(label, button);
    }),
  ];

  return Object.freeze({
    maskExtraRows,
    filterRows,
    sync() {
      stepsField.input.value = String(maskFilters.maskSteps);
      cavityField.input.value = String(maskFilters.cavityFactor);
      strengthField.input.value = String(maskFilters.filterStrength);
      passesField.input.value = String(maskFilters.filterIterations);
      useMaskInput.checked = maskFilters.filterUseMask;
    },
  });
}

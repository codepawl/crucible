// One `quality` setting for render jobs: three Glaze raster tiers named by what the render is for. Nothing here renders.
// The raster options are plain data the preview page reads; the rest decides, from the device and the job, which tier can run.

/** Worst to best. */
export const QUALITY_TIERS = Object.freeze(['draft', 'realtime', 'realtime-high']);

/** What scene_capabilities topic jobs says about quality. The details are in docs/render-quality.md. */
export const RENDER_QUALITY_NOTE = 'settings.quality names what the render is for: draft (Glaze, light shading, no multisampling, coarse detail), realtime (Glaze defaults) or realtime-high (Glaze with 8 samples and finer detail; needs a hardware GPU). The same scene renders in any tier from a call that differs only in quality. A tier this device cannot run falls back one tier at a time, and submit returns quality { requested, picked, steps } with the missing capability of each step. quality is for choosing; settings.budget is for limits and picks the tier itself, so give one of them. tiers below lists which tiers this device can run.';

/** Glaze (CrucibleRenderer) options per raster tier. realtime keeps the preview's own defaults. */
export const RASTER_TIER_OPTIONS = Object.freeze({
  draft: Object.freeze({ samples: 1, shading: 'light', lodPixelError: 4 }),
  realtime: Object.freeze({}),
  'realtime-high': Object.freeze({ samples: 8, lodPixelError: 0.5 }),
});

export function parseQuality(value) {
  if (!QUALITY_TIERS.includes(value)) throw new TypeError(`quality must be one of ${QUALITY_TIERS.join(', ')}.`);
  return value;
}

/**
 * The raster options for a tier on a runtime backend. SwiftShader draws one sample whatever is asked, so a software runtime never
 * asks for more.
 */
export function rasterOptionsFor(tier, backend) {
  const options = RASTER_TIER_OPTIONS[tier] ?? RASTER_TIER_OPTIONS.realtime;
  return { ...options, samples: backend === 'cpu' ? 1 : options.samples ?? 4 };
}

/**
 * What stops a tier on this device, or undefined when it can run.
 */
export function missingCapability(tier, { backend }) {
  if (tier === 'realtime-high' && backend === 'cpu') {
    return 'a hardware GPU (this runtime runs on SwiftShader, which draws one sample per pixel)';
  }
  return undefined;
}

/** Which tiers this device can run, each with the backend that runs it or the capability it lacks. */
export function tierReport({ backend }) {
  return QUALITY_TIERS.map(tier => {
    const missing = missingCapability(tier, { backend });
    const runs = `Glaze raster${tier === 'draft' ? ', light shading' : ''}${backend === 'cpu' ? ', SwiftShader' : ''}`;
    return missing ? { tier, available: false, missing, fallsBackTo: QUALITY_TIERS[QUALITY_TIERS.indexOf(tier) - 1] } : { tier, available: true, runs };
  });
}

/**
 * Turns a requested tier into the job settings to run. A tier that cannot run gives way to the one below it, and every step
 * says what was missing. `base` is the caller's settings without `quality`; the result's `report` always names the tier picked.
 */
export function applyQuality({ quality, base, backend }) {
  const requested = parseQuality(quality);
  const steps = [];
  let tier = requested;
  while (true) {
    const missing = missingCapability(tier, { backend });
    if (!missing) break;
    const lower = QUALITY_TIERS[QUALITY_TIERS.indexOf(tier) - 1];
    steps.push({ from: tier, to: lower, missing });
    tier = lower;
  }
  const settings = { ...base, quality: tier };
  const message = steps.length
    ? `quality ${requested} could not run, so ${tier} ran: ${steps.map(step => `${step.from} lacks ${step.missing}`).join('; ')}.`
    : undefined;
  return { settings, report: { requested, picked: tier, ...(steps.length ? { steps, message } : {}) } };
}

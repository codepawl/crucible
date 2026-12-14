// What scene_capabilities says about Next-Best-View framing. Kept apart from agent-scene-capabilities.js so scene bundles stay within budget.
export const NBV_CAPABILITIES = Object.freeze({
  lookCamera: 'scene_look camera: "auto" or { mode: "nbv", focus?: [nodeIds] } frames changed/faulty nodes without mutating scene.camera.',
  reviewShot: 'scene_review shots[].nbv: true or { focus?: [nodeIds] } solves a per-shot NBV camera.',
  focusFallback: 'Explicit focus IDs > lastApplyDiff + linter findings > visible scene meshes (excluding Automatic floor and oversized floor planes).',
  note: 'Clamps inside room walls, avoids solid geometry within 0.12 m, and prefers views perpendicular to PENETRATION/FLOATING gaps.',
});

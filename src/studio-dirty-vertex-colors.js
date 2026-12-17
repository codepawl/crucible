// Builds deterministic Dirty Vertex Colors recipe edits combining smoothed concavity curvature and ray-cast occlusion.
const BASE_OCCLUSION_RAYS = 16;
const MAX_OCCLUSION_VERTICES_WORK = 2_000_000;

function clampUnit(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 1));
}

function roundWeight(value) {
  return Math.round(clampUnit(value) * 10000) / 10000;
}

/** Plans deterministic recipe edits that shade crevices dark and exposed ridges bright into vertex colors. */
export function planDirtyVertexColorEdits({ vertexCount = 0, strength = 1 } = {}) {
  const mixStrength = roundWeight(strength);
  const rays = vertexCount > 0
    ? Math.max(1, Math.min(BASE_OCCLUSION_RAYS, Math.floor(MAX_OCCLUSION_VERTICES_WORK / vertexCount)))
    : BASE_OCCLUSION_RAYS;

  return [
    { op: 'vertex_group', select: { all: true }, name: 'curvature', measure: 'curvature', gain: 3 },
    { op: 'vertex_group', select: { all: true }, name: 'occlusion', measure: 'occlusion', rays, seed: 0 },
    {
      op: 'vertex_group',
      select: { all: true },
      name: 'dirty',
      field: {
        saturate: {
          mix: [
            0.5,
            {
              blur: {
                value: {
                  sub: [
                    { attr: 'group', name: 'curvature' },
                    { mul: [{ attr: 'group', name: 'occlusion' }, 0.55] },
                  ],
                },
                iterations: 2,
                weight: 0.45,
              },
            },
            mixStrength,
          ],
        },
      },
    },
    {
      op: 'vertex_color',
      select: { all: true },
      gradient: {
        group: 'dirty',
        colors: [
          [0.14, 0.11, 0.09],
          [0.76, 0.75, 0.73],
          [0.98, 0.96, 0.92],
        ],
      },
    },
  ];
}

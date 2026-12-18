// What `scene_export_glb` leaves out of the file, as plain strings an agent reads before it ships the GLB.
// A leaf module: the MCP server bundle and the preview page both import it.

/** The node track properties the exported clip carries. */
export const BAKED_NODE_PROPERTIES = Object.freeze(['translation', 'rotation', 'scale']);

/** What the GLB carries and drops, served by scene_capabilities topic export. */
export const GLB_EXPORT_NOTES = Object.freeze({
  writes: [
    'Meshes in their current pose (IK, node overrides and motion at motionTime included), materials, pattern and imported textures, skins and morph weights.',
    'Motion tracks of node translation, rotation and scale, and of bones, as one clip named motion baked at 30 frames a second (up to 901 keys and 128 moving parts; a part under a moved group moves with it). Pass motionTime for one pose without a clip.',
    'The camera (a glTF perspective camera at its current pose) and the point and spot lights and the sun (KHR_lights_punctual, which scene_asset_catalog reads back).',
    'Area lights as spot lights, since the extension has no area type: a spot at the light with a cone of 90 degrees half-angle along its normal and half the intensity, so the total power matches, and the width and height in extras.areaLight (the loader reads that back into an area light). They go into the clip export too, with the sun.',
    'With clip on an imported asset: that source clip (translation, rotation, scale and morph weights).',
    'With variants (or recipe.output.variants) on GLB: up to 16 named KHR_materials_variants looks [{ name, materials: { <partName>: <materialId | partName | inlinePbrRecord> } }].',
    'With textureCompression ktx2-download (light file) or ktx2-hero (sharp colour) on GLB: PNG/JPEG re-encoded as KTX2 (by toktx in a Crucible checkout, else by the @codepawlhq/crucible-ktx2-encode addon), normal maps at most maxNormalTextureSize px (1024) except ones kept as they are (KTX2, or WebP and others in textureMemory.kept), and textureMemory in the result: estimated GPU bytes of the exported images and, for KTX2, of the source images.',
    'With format obj, stl or ply: triangles only, in unit (m, cm, mm, in, ft; defaults to recipe output.units or m) and up (y or z), optionally filtered by nodes (no textures, skins, lights, camera or animation).',
  ],
  drops: [
    'Motion tracks of node visible and opacity, material, morph, camera, light, sky and effects. The file holds their current pose.',
    'Area light portals (they emit nothing), sky, fog and effects. The area lights are not dropped but approximated: see the spot lights above.',
    'Reference images, which are drawn in previews only.',
  ],
  result: 'The result lists each authored thing left out in omitted, such as "motion tracks (3: camera 1, material 1, node 1)" or "area lights (2)". An empty omitted list means nothing authored was dropped.',
});

function trackCountsByKind(tracks) {
  const counts = new Map();
  for (const track of tracks) counts.set(track.kind, (counts.get(track.kind) ?? 0) + 1);
  return [...counts].sort(([first], [second]) => first.localeCompare(second)).map(([kind, count]) => `${kind} ${count}`);
}

/**
 * Lists the authored things a GLB export did not write.
 * `written` says what it did write: `boneIds` (nodes whose tracks the rig clip baked), `nodeTracks` (the node translation,
 * rotation and scale tracks baked into the clip), `camera` and `lights` (point and spot lights).
 */
export function omittedFromGlb(recipe, { boneIds = [], nodeTracks = false, camera = false, lights = false, areaLights = false, skippedParts = 0 } = {}) {
  const bones = new Set(boneIds);
  const omitted = [];
  if (skippedParts) omitted.push(`${skippedParts} unrendered part${skippedParts === 1 ? '' : 's'}`);
  const tracks = (recipe.motion?.tracks ?? []).filter(track => track.muted || !(track.kind === 'node'
    && (bones.has(track.id) || (nodeTracks && BAKED_NODE_PROPERTIES.includes(track.property)))));
  if (tracks.length) omitted.push(`motion tracks (${tracks.length}: ${trackCountsByKind(tracks).join(', ')})`);
  if (recipe.camera && !camera) omitted.push('camera');
  const environment = recipe.environment ?? {};
  const areaLightCount = environment.areaLights?.length ?? 0;
  const portalCount = (environment.areaLights ?? []).filter(light => light.portal === true).length;
  const unwrittenPointAndSpot = lights ? 0 : (environment.pointLights?.length ?? 0) + (environment.spotLights?.length ?? 0);
  if (!areaLights) {
    if (unwrittenPointAndSpot) omitted.push(`lights (${unwrittenPointAndSpot + areaLightCount})`);
    else if (areaLightCount) omitted.push(`area lights (${areaLightCount})`);
  } else {
    if (unwrittenPointAndSpot) omitted.push(`lights (${unwrittenPointAndSpot})`);
    if (areaLightCount > portalCount) omitted.push(`area lights approximated as spot lights (${areaLightCount - portalCount})`);
    if (portalCount) omitted.push(`area light portals (${portalCount})`);
  }
  const referenceImageCount = environment.referenceImages?.length ?? 0;
  if (referenceImageCount) omitted.push(`reference images (${referenceImageCount})`);
  if (environment.frameOverlay) omitted.push('frame overlay');
  return omitted;
}

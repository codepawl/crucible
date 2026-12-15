// What scene_capabilities topic applyOperations says. scene_apply types these rarely used operations as one shared
// branch to keep its schema small, so their fields live here. The backend checks every field and names the fix.
// It lives apart from agent-scene-capabilities.js, which every agent scene bundle carries; the MCP host adds it.

export const FOLDED_APPLY_OPERATION_NOTES = Object.freeze({
  'bake-motion': '{ nodes [node IDs, 32 at most], start, end, step, tolerance }: samples motion into keyframes. More: topic motionBake.',
  'fracture-node': '{ node, cells 2-64, strength N s, seed, impact [x,y,z], impactRadius, density, friction }: breaks a convex root node into glued physics pieces. More: topic physics.',
  'separate-faces': '{ node, faces | by (loose|material|semantic), id?, sealCaps?, pivot? (keep|centroid|bottom_center), creaseAngle?, minFaces? }: splits picked faces or auto-segments a mesh node into separate part nodes with optional cap sealing and pivot centering.',
  'join-meshes': '{ node, nodes [node IDs, 32 at most] }: adds the meshes of nodes to the mesh of node, each placed where it stood in the world, and removes those nodes. Nodes with different materials merge into one slotted mesh preserving each material.',
  'assign-face-material': '{ node, faces [face numbers of the mesh, as edit mode counts them], slot? | material? }: assigns the picked faces to a slot (by slot index or material ID, adding a slot if needed); a shared mesh geometry is copied first.',
  'add-explosion': '{ id, center [x,y,z], size m 0.5-100, ... }: layered blast. More: topic explosion.',
  'apply-transform': '{ node, parts?: ["location", "rotation", "scale"] }: folds location, rotation and scale into the geometry of the node (all three when parts is left out); the node then reads 0, no turn and 1 and looks the same. A shape becomes a mesh; a geometry other nodes share is copied for this node. Refused for a node with children, modifiers, a motion track or an imported file. A negative scale keeps faces outward. More: docs/agent-scene.md.',
  'set-dimensions': '{ node, size?: [width, height, depth], width?, height?, depth?, keepProportions?, unit? }: makes the part measure exactly that size along its own axes in the world (the size scene_inspect measure reports) by solving the node scale; lengths are metres unless unit is m|cm|mm|ft|in. Axes left out keep their size; keepProportions with one axis scales the others by the same factor. Refused for a group. More: docs/agent-scene.md.',
  'set-origin': '{ node, to: "geometry" | "bottom" | "point", point?: [x,y,z] }: moves the point the node turns and scales about, in the unscaled space of the object: the middle of its bounds, the middle of its lowest face, or point. Nothing moves on screen; children stay in place.',
  settle: '{ settle: { id, geometry, material, colliders, ... } }: drops parts until they rest. More: topic settle.',
  'set-armatures': '{ armatures: [...] or null }: the same array as recipe.armatures in scene_create, 16 at most. More: topic armatures.',
  'set-physics': '{ physics: {...} or null }: the same object as recipe.physics in scene_create. More: topic physics.',
  'set-cloth': '{ cloth: {...} or null }: the same object as recipe.cloth in scene_create. More: topic cloth.',
  'set-timeline': '{ timeline: {...} or null }: the same object as recipe.timeline in scene_create. More: topic timeline.',
  'set-particles': '{ particles: {...} or null }: the same object as recipe.particles in scene_create. More: topic particles.',
  'set-bake': '{ bake: {...} or null }: the same object as recipe.bake in scene_create. More: topic bake.',
  'set-pixel-grid': '{ pixelGrid: { width, height, pad } or null }: low-res pixel-art render, as recipe.pixelGrid.',
  'set-output': '{ output: { width, height, fps, units } or null }: the picture size and frame rate renders start from, as recipe.output; a job passes its own to override.',
  'set-collections': '{ collections: [{ id, label, visible, parent }] or null }. More: topic collections.',
  'set-post-passes': '{ postPasses: [{ name, fragment, uniforms, scale }] or null }: as recipe.postPasses. More: topic postPasses.',
  'set-game': '{ game: {...} or null }: playable setup as plain JSON, never code, as recipe.game. More: topic game.',
  'set-shadow': '{ shadow: { target [x,y,z], extent, distance, near, far, hard } }: directional shadow coverage; only the fields given change.',
  operator: '{ name, ...fields }: runs one named one-shot operator, one undo step, all or nothing. The operators, their fields and what they do: topic operators.',
  'remove-material': '{ id }: removes a material that no node uses.',
});

export const FOLDED_APPLY_OPERATION_TYPES = Object.freeze(Object.keys(FOLDED_APPLY_OPERATION_NOTES));

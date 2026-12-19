// Guides under docs/ that the site serves as /<name>. prepare-release.mjs copies each one into public/.
// A guide that a published page or llms.txt links to belongs here, or check-published-site.mjs fails the build.
export const publishedDocuments = [
  'scene-graph.md', 'modeling.md', 'animation-curves.md', 'animation-mixer.md',
  'gltf-morph.md', 'morph-targets.md', 'skinning.md', 'physics.md',
  'export-glb.md', 'sculpt.md', 'surface.md', 'mesh-query.md', 'mesh.md','primitives.md', 'shrinkwrap.md',
  'retarget.md',
  'skeleton-pose.md',
  'prop-grip.md',
  'vegetation.md', 'terrain.md', 'floor-plan.md', 'grass.md', 'clutter.md', 'light-bake.md', 'seamless-loop.md',
  'camera-path.md', 'lighting.md', 'volumetric.md', 'film-physics.md',
  'audio.md',
  'surface-attachment.md',
  'agent-scene.md',
  'mcp.md',
  'mcp-reference.md',
  'agent-look.md',
  'agent-fit-look.md',
  'agent-asset.md',
  'agent-render-jobs.md',
  'agent-motion.md',
  'agent-character-motion.md',
  'agent-review.md',
  'finding-contract.md',
  // Guides that other published guides and llms.txt link to (#1249).
  'addons.md', 'reference-fit.md', 'scene-query.md', 'line-art.md', 'rain.md', 'mesh-blend.md', 'kinetic-text.md', 'material-maps.md', 'user-passes.md', 'clip-planes.md', 'meshlets.md',
  'canvas2d-overlay.md', 'culling-lod.md', 'cru-v2-video.md', 'device-policy.md', 'packs.md', 'pack.md', 'showcase.md', 'cli-agent.md',
];

// Markdown files prepare-release.mjs writes into public/ besides the guides above. git ignores public/*.md, so every
// other Markdown file there is a stale copy of a guide that left the list.
const releaseNotesAndGuide = ['changelog.md', 'guide.md', 'gltf.md'];

/** The Markdown names in `publicFileNames` that no release writes, so a deploy would serve a page that is gone. */
export function staleDocumentCopies(publicFileNames) {
  const written = new Set([...releaseNotesAndGuide, ...publishedDocuments]);
  return publicFileNames.filter(name => name.endsWith('.md') && !written.has(name));
}

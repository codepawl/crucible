import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Fingerprint the actual output. A new build can reuse unchanged files even if another
// part of a split scene changed. Leave dev files alone so edits appear on reload.
async function describeAssets(folder, id) {
  const names = await readdir(folder);
  if (!names.includes('scene.json')) return;
  const manifest = join(folder, 'scene.json');
  const scene = JSON.parse(await readFile(manifest, 'utf8'));
  scene.assetVersions = {};
  for (const name of names.sort()) {
    if (!/\.(glb|bin|hdr)$/.test(name)) continue;
    const bytes = await readFile(join(folder, name));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    scene.assetVersions[`/showcase/${id}/${name}`] = { sha256, size: bytes.length };
  }
  await writeFile(manifest, JSON.stringify(scene));
}

export function sceneAssets() {
  return {
    name: 'scene-assets',
    apply: 'build',
    async writeBundle({ dir }) {
      const root = join(dir, 'showcase');
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory()) await describeAssets(join(root, entry.name), entry.name);
      }
    },
  };
}

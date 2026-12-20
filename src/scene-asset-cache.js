// Large meshes can exceed the browser's HTTP cache entry limit. Keep one verified
// version per URL, so changing the scene does not leave old copies behind.
export async function openSceneAssetCache(version) {
  if (!version || !globalThis.crypto?.subtle) return null;
  try {
    return await globalThis.caches?.open('crucible-scene-assets-v1');
  } catch {
    return null;
  }
}

export async function readSceneAsset(cache, url, version) {
  try {
    const entry = await cache.match(url);
    if (entry?.headers.get('x-asset-sha256') !== version.sha256) return null;
    const blob = await entry.blob();
    return blob.size === version.size ? blob : null;
  } catch {
    return null;
  }
}

export async function saveSceneAsset(cache, url, version, blob) {
  if (blob.size !== version.size) return;
  try {
    // An open page may download a newer deploy's bytes with the previous manifest.
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (sha256 !== version.sha256) return;
    await cache.put(url, new Response(blob, { headers: { 'x-asset-sha256': sha256 } }));
  } catch {
    // A full or unavailable cache must not prevent displaying the download.
  }
}

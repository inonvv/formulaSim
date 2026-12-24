/**
 * dispose.js — free the GPU memory of an object tree that left the scene.
 *
 * scene.remove() alone frees nothing: the renderer holds geometry buffers and
 * textures until dispose(). A resource that is still used elsewhere is safe to
 * pass through here; three.js uploads it again on its next draw.
 */
export function disposeTree(root) {
  const seen = new Set();
  root?.traverse(obj => {
    if (obj.geometry) seen.add(obj.geometry);
    for (const mat of [obj.material].flat()) {
      if (!mat) continue;
      seen.add(mat);
      for (const v of Object.values(mat)) if (v?.isTexture) seen.add(v);
    }
  });
  for (const res of seen) res.dispose();
}

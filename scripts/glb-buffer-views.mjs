// Lays the binary chunk of a GLB out again after some buffer views got new bytes. It imports nothing, so the MCP bundle and
// the texture scripts share it.

// The bytes a buffer view really owns in the first buffer: a meshopt view keeps its data in the extension, not in the view.
function dataRangeOf(view) {
  const meshopt = view.extensions?.EXT_meshopt_compression;
  if (meshopt) return { owner: meshopt, buffer: meshopt.buffer ?? 0 };
  return { owner: view, buffer: view.buffer ?? 0 };
}

/**
 * Lays the first buffer out again with `replacementByView` (bufferView index to new bytes) swapped in, every view 4-byte aligned.
 * Views of other buffers and the bytes a meshopt view owns are copied unchanged. Updates the views in `json` and returns the new
 * binary chunk with the total size of the image views.
 */
export function repackBufferViews(json, binary, replacementByView) {
  const chunks = [];
  let offset = 0;
  const append = bytes => {
    const start = offset;
    chunks.push(bytes);
    offset += bytes.length;
    const padding = (4 - (offset % 4)) % 4;
    if (padding) {
      chunks.push(Buffer.alloc(padding));
      offset += padding;
    }
    return start;
  };
  let imageBytesAfter = 0;
  json.bufferViews.forEach((view, index) => {
    const { owner, buffer: bufferIndex } = dataRangeOf(view);
    if (bufferIndex !== 0) return;
    const replacement = replacementByView.get(index);
    const bytes = replacement ?? binary.subarray(owner.byteOffset ?? 0, (owner.byteOffset ?? 0) + owner.byteLength);
    if (json.images?.some(image => image.bufferView === index)) imageBytesAfter += bytes.length;
    owner.byteOffset = append(bytes);
    owner.byteLength = bytes.length;
  });

  return { packed: Buffer.concat(chunks), imageBytesAfter };
}

// Loads a font file from the --assets folder for the text geometry: the same folder rules as every catalog file (regular file,
// no link, stays inside the folder), then the parser of src/font-file.js. After it, `text(..., { font: { file } })` can use the font.
import { readCatalogFile } from './agent-asset-catalog.mjs';
import { checkedFontFilePath, registerFontFile } from '../src/font-file.js';

/** Reads `file` (a path like "fonts/MyFont.ttf") from `assetDirectory` and registers it under that path. Returns the parsed font. */
export async function loadFontFileFromAssetFolder(assetDirectory, file) {
  const path = checkedFontFilePath(file);
  const { bytes } = await readCatalogFile(assetDirectory, path);
  return registerFontFile(path, bytes);
}

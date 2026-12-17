// The pictures at the top of README.md and how each one is made. Pure data and option parsing, so a test can read it
// without starting Chrome; scripts/render-readme-previews.mjs does the rendering.

/**
 * renderer:
 *   media      scripts/render-media.mjs on a page of the site or a showcase scene.json (Chrome, GPU)
 *   recipe     a scene recipe from scripts/readme-previews/, rendered through the MCP render job tools
 * Every still and clip is rendered STILL_SUPERSAMPLE times wider and taller than it is published and then
 * shrunk with a Lanczos filter, which measured sharper than rendering at the published size (docs/readme-previews.md has the numbers).
 * Still sizes and clip frame counts (renderFps x renderSeconds, played at playFps) match the files published in public/previews. A clip keeps its WebP under maxBytes.
 */
export const PREVIEWS = [
  { name: 'showcase-hydro', kind: 'still', renderer: 'media', width: 1280, height: 720, quality: 84,
    mediaArguments: ['--scene', 'file', '--config', 'public/showcase/hydro/scene.json'] },
  { name: 'showcase-airport', kind: 'still', renderer: 'media', width: 1280, height: 720, quality: 86,
    mediaArguments: ['--scene', 'file', '--config', 'public/showcase/airport/scene.json'] },
  { name: 'showcase-port', kind: 'still', renderer: 'media', width: 1280, height: 720, quality: 86,
    mediaArguments: ['--scene', 'file', '--config', 'public/showcase/port/scene.json'] },
];

/** Original Crucible README pictures kept as published files rather than rebuilt. */
export const KEPT_README_PICTURES = [
  'hero-teahouse',
  'feature-hydro-sweep',
  'feature-lighthouse-beam',
  'feature-port-sweep',
  'showcase-lighthouse',
];

export const PREVIEW_STILL_WIDTH = 640;
export const STILL_SUPERSAMPLE = 2;

export const USAGE = `Rebuild the pictures at the top of README.md.

Usage: node scripts/render-readme-previews.mjs [name ...] [options]

  name ...            only these previews (default: all ${PREVIEWS.length}): ${PREVIEWS.map(preview => preview.name).join(', ')}
  --preview <dir>     small, low-quality renders written to <dir> instead of public/previews
  --pairs <dir>       also write readme-<name>-pair.png (stills) or .mp4 (clips), old left and new right, into <dir>
  --work <dir>        scratch folder for frames and clips (default artifacts/readme-previews)
  --help              print this text`;

const VALUE_OPTIONS = new Set(['--preview', '--pairs', '--work']);
const SWITCH_OPTIONS = new Set(['--help']);

/** Turns the command line into { names, preview, pairs, work, help }; throws an error that says what to pass instead. */
export function parseArguments(argumentList) {
  const options = { names: [], preview: null, pairs: null, work: null, help: false };
  for (let index = 0; index < argumentList.length; index++) {
    const argument = argumentList[index];
    if (SWITCH_OPTIONS.has(argument)) {
      if (argument === '--help') options.help = true;
    } else if (VALUE_OPTIONS.has(argument)) {
      const value = argumentList[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`Option ${argument} needs a folder, for example ${argument} artifacts/readme-previews.`);
      options[argument.slice(2)] = value;
    } else if (argument.startsWith('--')) {
      throw new Error(`Unknown option ${argument}. Run with --help to see the options.`);
    } else {
      options.names.push(argument);
    }
  }
  const known = PREVIEWS.map(preview => preview.name);
  for (const name of options.names) {
    if (!known.includes(name)) throw new Error(`Unknown preview "${name}". Pass one of: ${known.join(', ')}.`);
  }
  return options;
}

/** The previews to render for parsed options, in table order. */
export function selectPreviews(options) {
  return options.names.length ? PREVIEWS.filter(preview => options.names.includes(preview.name)) : PREVIEWS;
}

/** The size a preview is rendered at: its published size, or in preview mode a still of PREVIEW_STILL_WIDTH (clips are already small). */
export function renderSize(preview, previewMode) {
  if (!previewMode || preview.kind === 'clip' || preview.width <= PREVIEW_STILL_WIDTH) return { width: preview.width, height: preview.height };
  const width = PREVIEW_STILL_WIDTH;
  return { width, height: 2 * Math.round(preview.height * width / preview.width / 2) };
}

/** The size a picture is drawn at before it is shrunk to its published size: STILL_SUPERSAMPLE times larger in a full-quality run. */
export function drawSize(preview, previewMode) {
  const size = renderSize(preview, previewMode);
  return !previewMode ? { width: size.width * STILL_SUPERSAMPLE, height: size.height * STILL_SUPERSAMPLE } : size;
}

/** The names of public/previews pictures that README.md shows, in the order they appear. */
export function previewNamesInReadme(readmeText) {
  return [...readmeText.matchAll(/\/previews\/([a-z0-9-]+)\.webp/g)].map(match => match[1]);
}

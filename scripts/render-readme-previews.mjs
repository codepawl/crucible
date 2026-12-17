// Rebuilds the pictures at the top of README.md (public/previews/*.webp) from the current code, so they show today's look.
//   node scripts/render-readme-previews.mjs [name ...] [--preview <dir>] [--pairs <dir>]   (--help lists the options)
// The table of the pictures is scripts/readme-previews-plan.mjs. Rendering reuses scripts/render-media.mjs (site pages and
// showcase scenes) and the MCP render job tools (clips built from the recipes in scripts/readme-previews/).
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { USAGE, drawSize, parseArguments, renderSize, selectPreviews } from './readme-previews-plan.mjs';

const root = resolve(import.meta.dirname, '..');
const publishedFolder = join(root, 'public', 'previews');
const PREVIEW_WEBP_QUALITY = 40;
const PREVIEW_RECIPE_SAMPLES = 8;
const CLIP_QUALITY_LADDER = [95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35];

function ffmpegPath() {
  const local = join(homedir(), '.local', 'bin', 'ffmpeg.exe');
  return existsSync(local) ? local : 'ffmpeg';
}

function run(command, argumentList, label) {
  const result = spawnSync(command, argumentList, { cwd: root, stdio: 'inherit' });
  if (result.error) throw new Error(`${label}: could not start ${command} (${result.error.message}).`);
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status}.`);
}

function runNode(scriptAndArguments, label) {
  run(process.execPath, scriptAndArguments, label);
}

// ---------- Clips from recipes (MCP render job tools) ----------

async function renderRecipeClip(preview, size, options, outputMp4) {
  if (!existsSync(join(root, 'build', 'mcp', 'server.mjs'))) throw new Error('The MCP server is not built. Run "npm run build" and "node scripts/build-mcp.mjs" first.');
  const recipeModule = await import(pathToFileURL(join(root, 'scripts', 'readme-previews', `${preview.recipe}.recipe.mjs`)).href);
  const samples = options.preview ? PREVIEW_RECIPE_SAMPLES : preview.samples;
  const settings = recipeModule.renderSettings({ width: size.width, height: size.height, fps: preview.renderFps, seconds: preview.renderSeconds, samples });
  const jobsFolder = await mkdtemp(join(tmpdir(), 'readme-previews-jobs-'));
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin', 'crucible-mcp.mjs'), '--jobs', jobsFolder], stderr: 'ignore' });
  const client = new Client({ name: 'render-readme-previews', version: '1.0.0' });
  await client.connect(transport);
  try {
    const call = async (name, toolArguments) => {
      const result = await client.callTool({ name, arguments: toolArguments }, { timeout: 900000 });
      if (result.isError) throw new Error(`${name}: ${result.content?.[0]?.text}`);
      return result.structuredContent;
    };
    const created = await call('scene_create', { recipe: recipeModule.recipe });
    const submitted = await call('scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision, settings });
    for (;;) {
      const record = await call('scene_render_status', { jobId: submitted.jobId });
      if (record.state === 'completed') break;
      if (['cancelled', 'failed', 'interrupted'].includes(record.state)) throw new Error(`Render job of ${preview.name} ${record.state}: ${record.reason ?? ''}`);
      await delay(500);
    }
    const result = await call('scene_render_result', { jobId: submitted.jobId });
    await copyFile(result.artifacts[0].path, outputMp4);
  } finally {
    await client.close();
    await rm(jobsFolder, { recursive: true, force: true });
  }
}

// ---------- Site pages and showcase scenes (render-media) ----------

function renderMedia(preview, size, outputPath) {
  const kindArguments = preview.kind === 'clip'
    ? ['--kind', 'video', '--start', '0', '--duration', String(preview.renderSeconds), '--fps', String(preview.renderFps)]
    : ['--kind', 'image'];
  runNode(['scripts/render-media.mjs', ...kindArguments, ...preview.mediaArguments, '--width', String(size.width), '--height', String(size.height), '--output', outputPath], `render-media of ${preview.name}`);
}

// ---------- Encoding ----------

async function writeStill(pngFile, destination, preview, size, quality) {
  await sharp(pngFile).resize(size.width, size.height, { fit: 'fill' }).webp({ quality, effort: 6 }).toFile(destination);
}

function encodeClipAt(mp4File, destination, preview, size, quality) {
  const speedFilter = `scale=${size.width}:${size.height}:flags=lanczos,setpts=PTS*${preview.renderFps}/${preview.playFps}`;
  run(ffmpegPath(), ['-y', '-loglevel', 'error', '-i', mp4File, '-vf', speedFilter, '-r', String(preview.playFps), '-an',
    '-c:v', 'libwebp_anim', '-quality', String(quality), '-compression_level', '6', '-loop', '0', destination], `WebP encode of ${preview.name}`);
}

/** Encodes the clip at the best quality that keeps the file under the size of the one it replaces; preview mode uses one low quality. */
async function writeClip(mp4File, destination, preview, size, previewMode) {
  if (previewMode) {
    encodeClipAt(mp4File, destination, preview, size, PREVIEW_WEBP_QUALITY);
    return;
  }
  for (const quality of CLIP_QUALITY_LADDER) {
    encodeClipAt(mp4File, destination, preview, size, quality);
    if ((await stat(destination)).size <= preview.maxBytes) return;
  }
  throw new Error(`${preview.name} stays over ${preview.maxBytes} bytes even at quality ${CLIP_QUALITY_LADDER.at(-1)}. Shorten the clip or lower its size in scripts/readme-previews-plan.mjs.`);
}

// ---------- Old and new side by side ----------

const LABEL_HEIGHT = 36;

function labelSvg(text, width) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${LABEL_HEIGHT}"><rect width="100%" height="100%" fill="#111"/><text x="12" y="25" font-family="Arial, sans-serif" font-size="20" fill="#fff">${text}</text></svg>`);
}

async function pairFrame(oldFrame, newFrame, size) {
  const labelled = async (frame, text) => sharp({ create: { width: size.width, height: size.height + LABEL_HEIGHT, channels: 3, background: '#111' } })
    .composite([{ input: labelSvg(text, size.width), top: 0, left: 0 }, { input: await sharp(frame).resize(size.width, size.height, { fit: 'fill' }).png().toBuffer(), top: LABEL_HEIGHT, left: 0 }])
    .png().toBuffer();
  const left = await labelled(oldFrame, 'old (public/previews)');
  const right = await labelled(newFrame, 'new');
  return sharp({ create: { width: size.width * 2, height: size.height + LABEL_HEIGHT, channels: 3, background: '#111' } })
    .composite([{ input: left, top: 0, left: 0 }, { input: right, top: 0, left: size.width }]).png().toBuffer();
}

async function framesOf(webpFile) {
  const { pages = 1 } = await sharp(webpFile, { animated: true }).metadata();
  return Promise.all(Array.from({ length: pages }, (_, page) => sharp(webpFile, { page }).png().toBuffer()));
}

async function writePair(preview, newWebp, pairsFolder, size, workFolder) {
  await mkdir(pairsFolder, { recursive: true });
  const oldWebp = join(publishedFolder, `${preview.name}.webp`);
  const oldFrames = await framesOf(oldWebp);
  const newFrames = await framesOf(newWebp);
  const pairSize = preview.kind === 'clip' ? { width: size.width, height: size.height } : size;
  if (preview.kind === 'still') {
    await writeFile(join(pairsFolder, `readme-${preview.name}-pair.png`), await pairFrame(oldFrames[0], newFrames[0], pairSize));
    return;
  }
  const frameFolder = await mkdtemp(join(workFolder, `${preview.name}-pair-`));
  const frameCount = Math.max(oldFrames.length, newFrames.length);
  for (let index = 0; index < frameCount; index++) {
    const frame = await pairFrame(oldFrames[index % oldFrames.length], newFrames[index % newFrames.length], pairSize);
    await writeFile(join(frameFolder, `${String(index).padStart(4, '0')}.png`), frame);
  }
  const evenHeight = 2 * Math.ceil((pairSize.height + LABEL_HEIGHT) / 2);
  run(ffmpegPath(), ['-y', '-loglevel', 'error', '-framerate', String(preview.playFps), '-i', join(frameFolder, '%04d.png'),
    '-vf', `pad=${pairSize.width * 2}:${evenHeight}:0:0:#111111`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', join(pairsFolder, `readme-${preview.name}-pair.mp4`)], `pair video of ${preview.name}`);
  await rm(frameFolder, { recursive: true, force: true });
}

// ---------- Main ----------

async function renderPreview(preview, options, workFolder) {
  const previewMode = Boolean(options.preview);
  const size = renderSize(preview, previewMode);
  const drawnSize = drawSize(preview, previewMode);
  const destination = join(options.preview ? resolve(options.preview) : publishedFolder, `${preview.name}.webp`);
  const intermediate = join(workFolder, `${preview.name}.${preview.kind === 'clip' ? 'mp4' : 'png'}`);
  if (preview.renderer === 'recipe') await renderRecipeClip(preview, drawnSize, options, intermediate);
  else renderMedia(preview, drawnSize, intermediate);
  if (preview.kind === 'clip') await writeClip(intermediate, destination, preview, size, previewMode);
  else await writeStill(intermediate, destination, preview, size, previewMode ? PREVIEW_WEBP_QUALITY : preview.quality);
  const { size: bytes } = await stat(destination);
  const publishedFile = join(publishedFolder, `${preview.name}.webp`);
  const publishedNote = existsSync(publishedFile) ? `published ${(await stat(publishedFile)).size}` : 'not published yet';
  console.log(`${preview.name}: ${size.width}x${size.height}, ${bytes} bytes (${publishedNote}) -> ${destination}`);
  if (options.pairs && existsSync(publishedFile)) await writePair(preview, destination, resolve(options.pairs), size, workFolder);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const previews = selectPreviews(options);
  const workFolder = resolve(options.work ?? join(root, 'artifacts', 'readme-previews'));
  await mkdir(workFolder, { recursive: true });
  if (options.preview) await mkdir(resolve(options.preview), { recursive: true });
  const failures = [];
  for (const preview of previews) {
    try {
      await renderPreview(preview, options, workFolder);
    } catch (error) {
      failures.push(`${preview.name}: ${error.message}`);
      console.error(`${preview.name} failed: ${error.message}`);
    }
  }
  if (failures.length) throw new Error(`${failures.length} preview(s) failed:\n${failures.join('\n')}`);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

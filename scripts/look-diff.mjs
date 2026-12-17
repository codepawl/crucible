// Renders the same scenes on this checkout and on a base commit, on the same machine, and compares every pixel (#3761).
// Usage: node scripts/look-diff.mjs [--base <ref>] [--out <directory>] [--size <width>x<height>] [--backend cpu|gpu]
//        node scripts/look-diff.mjs --should-run [--base <ref>]   prints run=true when the change touches a look file, the bot's rule
// --base defaults to the first parent when HEAD is a merge commit (a pull request's merge ref), else the merge base with origin/main.
// The scenes are the site's recipe pages (scripts/recipe-catalog.mjs) and the look scenes in scripts/look-diff-scenes.mjs, built
// from this checkout, so both sides render the same input. Writes look-diff.json, summary.md and, for each frame that differs,
// <frame>.png with base, branch and the changed pixels side by side. Exits 0 whatever the verdict, and 1 when it cannot run.
// Build this checkout first (npm run build:lib, which also rebuilds build/mcp); the base worktree is built here.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodePng } from './agent-icon-png.mjs';
import { isLookFile } from './pr-metadata-check.mjs';
import { comparePixels, frameStatus, lookVerdict, sideBySidePng, summaryMarkdown } from './look-diff-compare.mjs';
import { LOOK_DIFF_SCENES } from './look-diff-scenes.mjs';
import { RECIPES, recipeForFrame } from './recipe-catalog.mjs';

const REPOSITORY_ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const RENDER_TIMEOUT_MILLISECONDS = 300000;
// A change to the look diff itself runs it, so the pull request that edits it shows it working.
const LOOK_DIFF_OWN_FILES = ['scripts/look-diff.mjs', 'scripts/look-diff-compare.mjs', 'scripts/look-diff-scenes.mjs', 'scripts/render-capture-size.mjs', '.github/workflows/look-diff.yml'];

/** True when a changed file is a look file by the PR metadata bot's rule, or a file of the look diff itself. */
export function shouldRunLookDiff(files) {
  const reasons = files.filter(file => isLookFile(file) || LOOK_DIFF_OWN_FILES.includes(file.filename)).map(file => file.filename);
  return { run: reasons.length > 0, reason: reasons.length ? `touches ${reasons.slice(0, 5).join(', ')}${reasons.length > 5 ? ', ...' : ''}` : 'no look file changed' };
}

export function parseLookDiffArguments(argumentList) {
  const options = { shouldRun: false, base: null, out: join(REPOSITORY_ROOT, 'artifacts', 'look-diff'), width: 480, height: 270, backend: 'cpu' };
  for (let index = 0; index < argumentList.length; index++) {
    const name = argumentList[index];
    if (name === '--should-run') {
      options.shouldRun = true;
      continue;
    }
    const value = argumentList[index + 1];
    if (value === undefined) throw new Error(`${name} needs a value. Options: --base <ref>, --out <directory>, --size <width>x<height>, --backend cpu|gpu.`);
    index++;
    if (name === '--base') options.base = value;
    else if (name === '--out') options.out = resolve(value);
    else if (name === '--size') {
      const match = /^(\d+)x(\d+)$/.exec(value);
      if (!match || Number(match[1]) < 64 || Number(match[2]) < 64 || Number(match[1]) > 1920 || Number(match[2]) > 1080) throw new Error('Pass --size as <width>x<height> from 64x64 to 1920x1080, for example --size 480x270.');
      options.width = Number(match[1]);
      options.height = Number(match[2]);
    } else if (name === '--backend') {
      if (!['cpu', 'gpu'].includes(value)) throw new Error('Pass --backend cpu or --backend gpu.');
      options.backend = value;
    } else throw new Error(`Unknown option ${name}. Options: --base <ref>, --out <directory>, --size <width>x<height>, --backend cpu|gpu.`);
  }
  return options;
}

/** Every frame both sides render: name, recipe and render settings. */
export function lookDiffFrames({ width, height }) {
  const frames = [];
  for (const recipe of RECIPES) {
    for (const frame of recipe.frames) {
      const settings = { kind: 'image', width, height, ...(recipe.clip ? { motion: { start: frame.time } } : {}) };
      frames.push({ name: `${recipe.slug}-${frame.id}`, recipe: recipeForFrame(recipe.slug, frame.id), settings });
    }
  }
  for (const scene of LOOK_DIFF_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), settings: { kind: 'image', width, height } });
  return frames;
}

function git(...gitArguments) {
  return execFileSync('git', ['-C', REPOSITORY_ROOT, ...gitArguments], { encoding: 'utf8' }).trim();
}

function resolveBaseCommit(base) {
  if (base) return git('rev-parse', '--verify', `${base}^{commit}`);
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ');
  if (parents.length > 2) return parents[1];
  return git('merge-base', 'HEAD', 'origin/main');
}

function run(command, commandArguments, cwd, extraEnvironment) {
  execFileSync(command, commandArguments, {
    cwd,
    env: extraEnvironment ? { ...process.env, ...extraEnvironment } : process.env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

// A detached worktree of the base sharing this checkout's node_modules when lockfiles match, else installing cleanly.
function prepareBaseCheckout(commit) {
  const root = join(REPOSITORY_ROOT, '.claude', 'worktrees', `look-diff-base-${commit.slice(0, 9)}-${process.pid}`);
  git('worktree', 'add', '--detach', root, commit);
  const headLock = join(REPOSITORY_ROOT, 'package-lock.json');
  const baseLock = join(root, 'package-lock.json');
  const sameDeps = existsSync(headLock) && existsSync(baseLock) && readFileSync(headLock, 'utf8') === readFileSync(baseLock, 'utf8');
  if (sameDeps) {
    symlinkSync(join(REPOSITORY_ROOT, 'node_modules'), join(root, 'node_modules'), 'dir');
  }
  const cleanup = () => {
    rmSync(join(root, 'node_modules'), { recursive: !sameDeps, force: true });
    try {
      git('worktree', 'remove', '--force', root);
    } catch (error) {
      console.error(`Could not remove the base worktree ${root}: ${error.message}`);
    }
  };
  try {
    if (!sameDeps) run('npm', ['ci', '--ignore-scripts', '--silent'], root);
    run('npm', ['run', 'build:lib', '--silent'], root, { COOK_DISABLE: '1' });
  } catch (error) {
    cleanup();
    throw error;
  }
  return { root, cleanup };
}

async function renderFrame(call, frame) {
  const created = await call('scene_create', { recipe: frame.recipe });
  if (created.isError) throw new Error(created.content?.[0]?.text ?? 'scene_create failed');
  const { sessionId } = created.structuredContent;
  try {
    const submitted = await call('scene_render_submit', { sessionId, expectedRevision: 0, settings: frame.settings });
    if (submitted.isError) throw new Error(submitted.content?.[0]?.text ?? 'scene_render_submit failed');
    const { jobId } = submitted.structuredContent;
    const deadline = Date.now() + RENDER_TIMEOUT_MILLISECONDS;
    for (;;) {
      const record = (await call('scene_render_status', { jobId })).structuredContent;
      if (record.state === 'completed') break;
      if (['cancelled', 'failed'].includes(record.state)) throw new Error(`render job ${record.state}: ${record.reason}`);
      if (Date.now() > deadline) throw new Error(`render job did not finish in ${RENDER_TIMEOUT_MILLISECONDS / 1000} s`);
      await delay(200);
    }
    const result = (await call('scene_render_result', { jobId })).structuredContent;
    return decodePng(readFileSync(result.artifacts[0].path));
  } finally {
    await call('scene_dispose', { sessionId });
  }
}

/** Renders the frames with the MCP server of one checkout. Returns a map of name to { image } or { error }. */
async function renderSide(root, frames, backend, label) {
  // Loaded here, so --should-run works before the dependencies are installed.
  const { Client } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  const jobs = join(tmpdir(), `crucible-look-diff-${label}-${process.pid}`);
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin', 'crucible-mcp.mjs'), '--backend', backend, '--jobs', jobs], cwd: root, stderr: 'ignore' });
  const client = new Client({ name: 'look-diff', version: '1.0.0' });
  await client.connect(transport);
  const results = new Map();
  try {
    const call = (name, toolArguments) => client.callTool({ name, arguments: toolArguments }, { timeout: RENDER_TIMEOUT_MILLISECONDS });
    for (const frame of frames) {
      try {
        results.set(frame.name, { image: await renderFrame(call, frame) });
      } catch (error) {
        results.set(frame.name, { error: `${label}: ${error.message}` });
      }
      console.log(`${label} ${frame.name} ${results.get(frame.name).error ? 'failed' : 'rendered'}`);
    }
  } finally {
    await client.close();
    rmSync(jobs, { recursive: true, force: true });
  }
  return results;
}

function compareSides(frames, baseResults, headResults, repeatResults, out) {
  return frames.map(frame => {
    const base = baseResults.get(frame.name);
    const head = headResults.get(frame.name);
    const error = base.error ?? head.error;
    if (error) return { name: frame.name, status: frameStatus({ error }), error };
    const comparison = comparePixels(base.image, head.image);
    const repeat = repeatResults.has(frame.name) ? repeatOf(head, repeatResults.get(frame.name)) : undefined;
    const status = frameStatus({ comparison, repeat });
    if (status !== 'identical' && !comparison.sizeChanged) writeFileSync(join(out, `${frame.name}.png`), sideBySidePng(base.image, head.image));
    return { name: frame.name, status, changedPixels: comparison.changedPixels, maxDelta: comparison.maxDelta, pixels: head.image.width * head.image.height };
  });
}

function repeatOf(head, repeated) {
  if (repeated.error) return { identical: false };
  return comparePixels(head.image, repeated.image);
}

function changedFiles(baseCommit) {
  const names = git('diff', '--name-only', baseCommit, 'HEAD').split('\n').filter(Boolean);
  return names.map(filename => ({ filename, patch: git('diff', baseCommit, 'HEAD', '--', filename) }));
}

async function main() {
  const options = parseLookDiffArguments(process.argv.slice(2));
  if (options.shouldRun) {
    const decision = shouldRunLookDiff(changedFiles(resolveBaseCommit(options.base)));
    const lines = `run=${decision.run}\nreason=${decision.reason}\n`;
    process.stdout.write(lines);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
    return;
  }
  if (!existsSync(join(REPOSITORY_ROOT, 'build', 'mcp', 'server.mjs'))) throw new Error('Run npm run build:lib first: this checkout\'s MCP server is not built.');
  const baseCommit = resolveBaseCommit(options.base);
  const headCommit = git('rev-parse', 'HEAD');
  mkdirSync(options.out, { recursive: true });
  const frames = lookDiffFrames(options);
  const baseCheckout = prepareBaseCheckout(baseCommit);
  let baseResults;
  try {
    baseResults = await renderSide(baseCheckout.root, frames, options.backend, 'base');
  } finally {
    baseCheckout.cleanup();
  }
  const headResults = await renderSide(REPOSITORY_ROOT, frames, options.backend, 'branch');
  const differing = frames.filter(frame => {
    const base = baseResults.get(frame.name);
    const head = headResults.get(frame.name);
    return !base.error && !head.error && !comparePixels(base.image, head.image).identical;
  });
  const repeatResults = differing.length ? await renderSide(REPOSITORY_ROOT, differing, options.backend, 'branch-again') : new Map();
  const results = compareSides(frames, baseResults, headResults, repeatResults, options.out);
  const report = { base: baseCommit, head: headCommit, size: { width: options.width, height: options.height }, backend: options.backend, frames: results };
  const verdict = lookVerdict(results);
  writeFileSync(join(options.out, 'look-diff.json'), `${JSON.stringify({ ...report, ...verdict }, null, 2)}\n`);
  const summary = summaryMarkdown(report);
  writeFileSync(join(options.out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pixels_unchanged=${verdict.pixelsUnchanged}\n`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('look-diff.mjs')) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

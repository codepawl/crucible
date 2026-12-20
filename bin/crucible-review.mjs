import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createCrucibleMcpClient, extractToolErrorText, parseToolResultPayload } from './crucible-mcp-client.mjs';

export const REVIEW_USAGE = 'crucible review <scene.cru> --out <new directory> [--plan <plan.json>] [--assets <directory>]';

async function readInput(path, limit) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error(`${path}: pass a regular file up to ${limit} bytes.`);
    const data = await file.readFile('utf8');
    try {
      return JSON.parse(data);
    } catch {
      throw new Error(`${path}: pass valid JSON.`);
    }
  } finally {
    await file.close();
  }
}

export function reviewPlan(plan) {
  const fields = ['operations', 'shots', 'watch', 'minVisiblePixels', 'separate', 'insideFrame', 'width', 'height'];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || Object.keys(plan).some(key => !fields.includes(key))) {
    throw new Error(`Pass a plan object with only these fields: ${fields.join(', ')}.`);
  }
  const { operations = [], shots = [{}], watch = [], width = 384, height = 216 } = plan;
  if (!Array.isArray(operations) || operations.length > 256) throw new Error('Pass an array of up to 256 operations.');
  if (!Array.isArray(shots) || shots.length < 1 || shots.length > 4) throw new Error('Pass 1 to 4 shots.');
  if (!Array.isArray(watch) || watch.length > 24 || watch.some(id => typeof id !== 'string' || !id || id.length > 128)) {
    throw new Error('Pass up to 24 node IDs in watch, each 1 to 128 characters.');
  }
  if (![width, height].every(size => Number.isInteger(size) && size >= 64 && size <= 480)) {
    throw new Error('Pass width and height as whole pixels from 64 to 480.');
  }
  const { minVisiblePixels = 0, separate = false, insideFrame = false } = plan;
  if (typeof insideFrame !== 'boolean' || (insideFrame && !watch.length)) {
    throw new Error('Pass insideFrame as a boolean and watch the IDs to keep away from the image edges.');
  }
  if (!Number.isInteger(minVisiblePixels) || minVisiblePixels < 0 || minVisiblePixels > width * height
    || (minVisiblePixels && !watch.length)) {
    throw new Error('Pass watch IDs and a whole minVisiblePixels from 0 to width times height.');
  }
  if (typeof separate !== 'boolean' || (separate && new Set(watch).size < 2)) {
    throw new Error('Pass separate as a boolean. To check separation, watch at least two different IDs.');
  }
  return { operations, shots, watch: [...new Set(watch)], minVisiblePixels, separate, insideFrame, width, height };
}

export function summarizeReview(review, watch, { minVisiblePixels = 0, separate = false, insideFrame = false } = {}) {
  const visibility = [];
  const measurements = [];
  for (const [index, shot] of review.shots.entries()) {
    for (const id of watch) {
      const label = shot.labels?.find(item => item.id === id);
      const sample = { shot: index + 1, motionTime: shot.motionTime, id };
      if (!label?.visible) {
        const state = !label ? 'unreported' : label.offscreen ? 'offscreen' : 'hidden';
        visibility.push({ ...sample, state, occludedBy: label?.occluded_by });
        continue;
      }
      const { visiblePixels, touching, touchesFrame } = label;
      measurements.push({ ...sample, visiblePixels, touching, touchesFrame });
      if ((minVisiblePixels && !visiblePixels) || (separate && !Array.isArray(touching))
        || (insideFrame && typeof touchesFrame !== 'boolean')) {
        visibility.push({ ...sample, state: 'unmeasured' });
        continue;
      }
      if (insideFrame && touchesFrame) visibility.push({ ...sample, state: 'at-edge' });
      if (visiblePixels < minVisiblePixels) visibility.push({ ...sample, state: 'small', visiblePixels });
      if (separate && touching.length) visibility.push({ ...sample, state: 'touching', touching });
    }
  }
  const checks = review.realism.checks.filter(item => item.status !== 'pass');
  return {
    revision: review.sourceRevision,
    shots: review.shots.length,
    renderers: [...new Set(review.shots.map(shot => shot.renderer).filter(Boolean))],
    checks: checks.map(({ check, status, fix }) => ({ check, status, fix })),
    visibility,
    ...(watch.length ? { measurements } : {}),
    passed: review.realism.passed && visibility.length === 0,
  };
}

async function checkedCall(client, name, args) {
  const response = await client.callTool(name, args);
  if (response.isError) throw new Error(extractToolErrorText(response));
  return response;
}

async function sampleScene(client, recipe, plan, directory) {
  const { operations, shots, watch, width, height } = plan;
  const opened = parseToolResultPayload(await checkedCall(client, 'scene_create', { recipe }));
  const session = { sessionId: opened.sessionId, expectedRevision: opened.revision };
  if (operations.length) {
    const edit = parseToolResultPayload(await checkedCall(client, 'scene_apply', { ...session, operations }));
    if (!edit.committed || edit.renderSucceeded === false) {
      throw new Error(edit.renderError?.message ?? 'The edit did not render. Check the operations and resource limits.');
    }
    session.expectedRevision = edit.revision;
  }
  const response = await checkedCall(client, 'scene_review', {
    ...session, shots, width, height, labels: watch.length > 0, ...(watch.length ? { watch } : {}), checks: 'realism',
  });
  const image = response.content.find(block => block.type === 'image' && block.mimeType === 'image/png');
  if (!image?.data) throw new Error('Missing review PNG. Check the MCP server version.');
  const review = parseToolResultPayload(response);
  const summary = summarizeReview(review, watch, plan);
  await mkdir(directory);
  await writeFile(join(directory, 'grid.png'), Buffer.from(image.data, 'base64'), { flag: 'wx' });
  await writeFile(join(directory, 'review.json'), JSON.stringify(review, null, 2), { flag: 'wx' });
  if (operations.length) await client.exportAndWriteRecipe(join(directory, 'edited.cru'), session);
  const timeline = recipe?.timeline ? { timeline: 'Grid excludes timeline text and cuts. Render the timeline to check them.' } : {};
  return { directory, ...summary, ...timeline };
}

export async function runReviewCommand(args, { connect = createCrucibleMcpClient, log = console.log, error = console.error } = {}) {
  try {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
      out: { type: 'string' }, plan: { type: 'string' }, assets: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) {
      log(REVIEW_USAGE);
      return 0;
    }
    if (positionals.length !== 1 || !values.out) throw new Error(REVIEW_USAGE);
    const existing = await lstat(values.out).catch(problem => {
      if (problem.code !== 'ENOENT') throw problem;
    });
    if (existing) throw new Error('Output exists. Pass a new directory with --out.');
    const plan = reviewPlan(values.plan ? await readInput(values.plan, 1024 * 1024) : {});
    const recipe = await readInput(positionals[0], 16 * 1024 * 1024);
    const tools = ['scene_capabilities', 'scene_create', 'scene_review'];
    if (plan.operations.length) tools.push('scene_apply', 'scene_export_recipe');
    const client = await connect({ tools, assetsDir: values.assets });
    try {
      const result = await sampleScene(client, recipe, plan, values.out);
      log(JSON.stringify(result));
      return result.passed ? 0 : 1;
    } finally {
      await client.close();
    }
  } catch (problem) {
    error(`crucible review: ${problem.code === 'EEXIST' ? 'Output exists. Pass a new directory with --out.' : problem.message}`);
    return 2;
  }
}

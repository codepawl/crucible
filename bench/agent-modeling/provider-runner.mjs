// Multi-provider agentic 3D benchmark and ablation runner (Wave 3 M4).
// Reuses Crucible's routed AI transport, provider registry, and stdio MCP client with
// dependency injection for deterministic offline testing.
//
// Usage:
//   node bench/agent-modeling/provider-runner.mjs --provider anthropic --model claude-sonnet-5-5 \
//     --linter on --v2 on --nbv on --suite v2 --runs 1 [--tasks v2-desk-stack] \
//     [--backend cpu] [--max-turns 30] [--label wave3] [--offline-mock path.json] [--dry-run] [--json]

import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  BUILT_IN_PROVIDERS,
  resolveRouteChain,
  summarizeRoute,
  withoutCredentialVariables,
} from '../../bin/crucible-ai-providers.mjs';
import {
  addTokenUsage,
  callRoutedModel,
  convertMessagesToOpenAi,
  emptyTokenUsage,
  toOpenAiResponsesToolDefinitions,
  toOpenAiToolDefinitions,
} from '../../bin/crucible-ai-transport.mjs';
import {
  createCrucibleMcpClient,
  parseToolResultPayload,
  resolveAgentToolSelection,
  toAnthropicToolDefinitions,
} from '../../bin/crucible-mcp-client.mjs';
import {
  createAgentScene,
  loadAllAgentSceneModules,
  loadMeshBooleans,
  loadPhysicsEngine,
} from '../../src/agent-scene.js';
import { createSceneBvhCache, runSceneGate } from '../../packages/linter/index.mjs';
import { askUserEnvironment } from './ask-user-environment.mjs';
import { benchTotals } from './bench-summary.mjs';
import { gradeRecipe } from './check.mjs';
import { countFixRounds, isMcpRender, isMcpWrite } from './fix-rounds.mjs';
import { gradeRecipeWithLinter } from './linter-grade.mjs';
import { BENCH_TASKS } from './suite.mjs';
import { PROMPT_PREAMBLE, TASKS, taskPrompt } from './tasks.mjs';
import { V2_TASKS, gradeV2Task } from './v2-tasks.mjs';

const providerRunnerDirectory = dirname(fileURLToPath(import.meta.url));
const repository = resolve(providerRunnerDirectory, '../..');
const resultsDirectory = join(providerRunnerDirectory, 'results');

/** Resolve the default benchmark summary JSON path inside `bench/agent-modeling/results/`. */
export function defaultOutputPath(label = 'provider-bench') {
  return join(resultsDirectory, `provider-${label}.json`);
}

export const VALID_SUITES = Object.freeze(['v1', 'v2', 'all']);
export const VALID_SWITCHES = Object.freeze(['on', 'off']);
export const DEFAULT_MAX_TURNS = 30;
export const DEFAULT_MAX_TOKENS = 16000;
export const DEFAULT_MAX_IMAGES = 4;
export const DEFAULT_TIMEOUT_SECONDS = 120;
export const DEFAULT_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 8;

const DEFAULT_TOKEN_RATE_USD_PER_MILLION = Object.freeze({ input: 3.0, output: 15.0 });
const MODEL_TOKEN_RATES = Object.freeze([
  Object.freeze({ pattern: /haiku/i, input: 1.0, output: 5.0 }),
  Object.freeze({ pattern: /sonnet/i, input: 3.0, output: 15.0 }),
  Object.freeze({ pattern: /opus/i, input: 15.0, output: 75.0 }),
  Object.freeze({ pattern: /flash|mini/i, input: 0.3, output: 2.5 }),
]);

/** Estimate USD spend from token counts using coarse per-family API rates for cost-cap guarding. */
export function estimateTokenCostUsd({ model = '', inputTokens = 0, outputTokens = 0 } = {}) {
  const modelText = String(model ?? '');
  const matchedRate = MODEL_TOKEN_RATES.find(entry => entry.pattern.test(modelText)) ?? DEFAULT_TOKEN_RATE_USD_PER_MILLION;
  const safeInput = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0;
  const safeOutput = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0;
  const usd = ((safeInput / 1_000_000) * matchedRate.input) + ((safeOutput / 1_000_000) * matchedRate.output);
  return Number(usd.toFixed(6));
}

const COMPILER_FINDING_CODES = new Set([
  'UNKNOWN_REF',
  'CYCLIC_CONSTRAINT',
  'CONFLICTING_CONSTRAINTS',
  'INVALID_PARAM',
  'EMPTY_CSG_RESULT',
  'NON_MANIFOLD',
  'INVERTED_NORMALS',
  'SELF_INTERSECTION',
]);

const TOPOLOGY_CODE_MAP = Object.freeze({
  'non-manifold-edge': 'NON_MANIFOLD',
  'boundary-edge': 'OPEN_BOUNDARY',
  'inverted-part': 'INVERTED_NORMALS',
  'inconsistent-winding': 'INCONSISTENT_WINDING',
  'degenerate-face': 'DEGENERATE_FACES',
  'loose-vertex': 'LOOSE_GEOMETRY',
  'intersecting-parts': 'INTERSECTING_PARTS',
  'self-intersection': 'SELF_INTERSECTION',
  'thin-wall': 'THIN_WALL',
  'floating-part': 'FLOATING_PART',
  'folded-face': 'FOLDED_FACE',
  'non-planar-quad': 'NON_PLANAR_QUAD',
  'skewed-quad': 'SKEWED_QUAD',
  asymmetric: 'ASYMMETRIC',
});

let gradingEnginesPromise = null;

/** Initialize lazy geometry, boolean, and physics modules once before grading recipes. */
export async function ensureGradingEnginesLoaded() {
  if (!gradingEnginesPromise) {
    gradingEnginesPromise = (async () => {
      await loadAllAgentSceneModules();
      await loadMeshBooleans();
      await loadPhysicsEngine();
    })();
  }
  return gradingEnginesPromise;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateSwitch(flagName, value) {
  if (!VALID_SWITCHES.includes(value)) {
    throw new RangeError(`${flagName} must be on or off, got "${value}".`);
  }
  return value;
}

function parsePositiveInteger(flagName, rawValue, minimum, maximum) {
  const parsed = /^-?\d+$/.test(String(rawValue)) ? Number(rawValue) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new RangeError(`${flagName} must be an integer from ${minimum} to ${maximum}, got "${rawValue}".`);
  }
  return parsed;
}

function parsePositiveNumber(flagName, rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new RangeError(`${flagName} must be a finite number above 0, got "${rawValue}".`);
  }
  return parsed;
}

/** Parse and validate CLI arguments for the multi-provider benchmark runner. */
export function parseProviderBenchArguments(argumentList = []) {
  const { values } = parseArgs({
    args: argumentList,
    allowPositionals: false,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      linter: { type: 'string', default: 'on' },
      v2: { type: 'string', default: 'on' },
      nbv: { type: 'string', default: 'on' },
      suite: { type: 'string', default: 'all' },
      tasks: { type: 'string' },
      runs: { type: 'string', default: '1' },
      concurrency: { type: 'string', default: String(DEFAULT_CONCURRENCY) },
      'max-cost-usd': { type: 'string' },
      backend: { type: 'string', default: 'gpu' },
      'max-turns': { type: 'string', default: String(DEFAULT_MAX_TURNS) },
      'max-tokens': { type: 'string', default: String(DEFAULT_MAX_TOKENS) },
      'max-images': { type: 'string', default: String(DEFAULT_MAX_IMAGES) },
      timeout: { type: 'string', default: String(DEFAULT_TIMEOUT_SECONDS) },
      tools: { type: 'string', default: 'core' },
      label: { type: 'string', default: 'provider-bench' },
      'offline-mock': { type: 'string' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  const linter = validateSwitch('--linter', values.linter);
  const v2 = validateSwitch('--v2', values.v2);
  const nbv = validateSwitch('--nbv', values.nbv);
  if (!VALID_SUITES.includes(values.suite)) {
    throw new RangeError(`--suite must be one of ${VALID_SUITES.join(', ')}, got "${values.suite}".`);
  }
  if (!['cpu', 'gpu'].includes(values.backend)) {
    throw new RangeError(`--backend must be cpu or gpu, got "${values.backend}".`);
  }
  resolveAgentToolSelection(values.tools);

  const runs = parsePositiveInteger('--runs', values.runs, 1, 100);
  const concurrency = parsePositiveInteger('--concurrency', values.concurrency, 1, MAX_CONCURRENCY);
  const maxCostUsd = values['max-cost-usd'] !== undefined
    ? parsePositiveNumber('--max-cost-usd', values['max-cost-usd'])
    : null;
  const maxTurns = parsePositiveInteger('--max-turns', values['max-turns'], 1, 60);
  const maxTokens = parsePositiveInteger('--max-tokens', values['max-tokens'], 256, 64000);
  const maxImages = parsePositiveInteger('--max-images', values['max-images'], 0, 10);
  const timeout = parsePositiveInteger('--timeout', values.timeout, 10, 600);

  const offlineMock = values['offline-mock'] ? values['offline-mock'].trim() : null;
  const provider = values.provider
    ? values.provider.trim()
    : (offlineMock ? 'mock' : 'anthropic');

  return {
    help: false,
    provider,
    model: values.model ? values.model.trim() : null,
    modelExplicit: Boolean(values.model && values.model.trim()),
    linter,
    v2,
    nbv,
    suite: values.suite,
    tasks: values.tasks ? values.tasks.split(',').map(entry => entry.trim()).filter(Boolean) : null,
    runs,
    concurrency,
    maxCostUsd,
    backend: values.backend,
    maxTurns,
    maxTokens,
    maxImages,
    timeout,
    tools: values.tools,
    label: values.label.trim() || 'provider-bench',
    offlineMock,
    out: values.out ? resolve(values.out) : null,
    dryRun: Boolean(values['dry-run']),
    json: Boolean(values.json),
  };
}

/** Build the ordered task list for `--suite v1|v2|all` and optional `--tasks`. */
export function selectSuiteTasks({ suite = 'all', tasks = null } = {}) {
  const v1BenchIds = new Set(BENCH_TASKS.map(entry => entry.id));
  const v1Tasks = TASKS.filter(task => v1BenchIds.has(task.id));
  const v2TaskIds = new Set(V2_TASKS.map(task => task.id));

  let pool;
  if (suite === 'v1') {
    pool = v1Tasks;
  } else if (suite === 'v2') {
    pool = V2_TASKS;
  } else if (suite === 'all') {
    pool = [...v1Tasks, ...V2_TASKS];
  } else {
    throw new RangeError(`--suite must be one of ${VALID_SUITES.join(', ')}, got "${suite}".`);
  }

  const annotated = pool.map(task => ({
    ...task,
    suite: v2TaskIds.has(task.id) ? 'v2' : 'v1',
  }));

  if (!tasks || tasks.length === 0) {
    return annotated;
  }

  const byId = new Map(annotated.map(task => [task.id, task]));
  const selected = [];
  const unknown = [];
  for (const id of tasks) {
    const found = byId.get(id);
    if (!found) {
      unknown.push(id);
    } else if (!selected.some(item => item.id === found.id)) {
      selected.push(found);
    }
  }
  if (unknown.length > 0) {
    throw new RangeError(`Unknown task ${unknown.join(', ')} for suite "${suite}". Valid tasks: ${annotated.map(task => task.id).join(', ')}.`);
  }
  return selected;
}

/** Build explicit `crucible-mcp` CLI args including `--linter`, `--v2`, and `--nbv` ablation flags. */
export function buildMcpServerArgs({
  backend = 'gpu',
  linter = 'on',
  v2 = 'on',
  nbv = 'on',
  tools = 'core',
  assetsDir = null,
  memoryMiB = 192,
  warmPreview = 'on',
  serverScript = join(repository, 'scripts', 'mcp-server.mjs'),
} = {}) {
  const toolSelection = resolveAgentToolSelection(tools);
  return [
    serverScript,
    '--backend', backend,
    '--memory', String(memoryMiB),
    '--warm-preview', warmPreview,
    '--linter', linter,
    '--v2', v2,
    '--nbv', nbv,
    ...(assetsDir ? ['--assets', resolve(assetsDir)] : []),
    '--tools', toolSelection.allowAll ? 'full' : toolSelection.allowedNames.join(','),
  ];
}

/** Build the provider-specific tool definitions for inspection, routing, or tests. */
export function buildProviderToolDefinitions(rawTools, anthropicTools, routeFormat) {
  if (routeFormat === 'anthropic') {
    return Array.isArray(anthropicTools) && anthropicTools.length > 0
      ? anthropicTools
      : toAnthropicToolDefinitions(rawTools, null);
  }
  if (routeFormat === 'openai-responses') {
    return toOpenAiResponsesToolDefinitions(rawTools);
  }
  return toOpenAiToolDefinitions(rawTools);
}

/** Resolve route plan for `provider` (supporting `'mock'` offline mode plus all built-in/custom routes). */
export async function resolveBenchRoutePlan({
  provider = 'anthropic',
  model = null,
  modelExplicit = false,
  environment = process.env,
  storeOptions = {},
} = {}) {
  if (provider === 'mock') {
    const resolvedModel = modelExplicit && model ? model : 'mock-vlm-1';
    const mockRoute = Object.freeze({
      name: 'mock',
      label: 'Offline Mock',
      format: 'mock',
      auth: 'none',
      managedProxy: false,
      baseUrl: 'mock://offline',
      apiKeyEnv: null,
      model: resolvedModel,
      attribution: false,
      capabilities: Object.freeze({ vision: true, tools: true, streaming: false }),
      allowGlobalEnvFallback: false,
    });
    return {
      routes: [mockRoute],
      primaryProvider: 'mock',
      primaryModel: resolvedModel,
      defaultProvider: 'mock',
    };
  }
  return resolveRouteChain({
    provider,
    model,
    modelExplicit,
    environment,
    storeOptions,
  });
}

function mapMcpContentToToolResultBlocks(mcpResult) {
  const rawBlocks = Array.isArray(mcpResult?.content) ? mcpResult.content : [];
  const mapped = [];
  for (const block of rawBlocks) {
    if (!block || typeof block !== 'object') {
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      mapped.push({ type: 'text', text: block.text });
    } else if (block.type === 'image' && typeof block.data === 'string') {
      mapped.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'image/png',
          data: block.data,
        },
      });
    }
  }
  if (mapped.length === 0) {
    mapped.push({ type: 'text', text: mcpResult?.isError ? 'Tool call failed with no output.' : 'OK' });
  }
  return mapped;
}

function pruneOlderImagesInMessages(messages, maxImages = DEFAULT_MAX_IMAGES) {
  const list = Array.isArray(messages) ? messages : [];
  const limit = Number.isFinite(maxImages) ? Math.max(0, Math.floor(maxImages)) : DEFAULT_MAX_IMAGES;
  let totalImages = 0;
  for (const message of list) {
    if (!message || message.role !== 'user' || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (block?.type === 'image') totalImages += 1;
      else if (block?.type === 'tool_result' && Array.isArray(block.content)) {
        for (const inner of block.content) {
          if (inner?.type === 'image') totalImages += 1;
        }
      }
    }
  }
  const keepFromIndex = Math.max(0, totalImages - limit);
  let seenImages = 0;
  const mapBlock = block => {
    if (!block || typeof block !== 'object') return block;
    if (block.type === 'image') {
      const index = seenImages++;
      return index < keepFromIndex ? { type: 'text', text: '[Previous preview image omitted]' } : block;
    }
    if (block.type === 'tool_result' && Array.isArray(block.content)) {
      return {
        ...block,
        content: block.content.map(inner => {
          if (inner?.type === 'image') {
            const index = seenImages++;
            return index < keepFromIndex ? { type: 'text', text: '[Previous preview image omitted]' } : inner;
          }
          return inner;
        }),
      };
    }
    return block;
  };
  return list.map(message => (
    message?.role === 'user' && Array.isArray(message.content)
      ? { ...message, content: message.content.map(mapBlock) }
      : message
  ));
}

function hasV2ConstraintsInNodes(nodes) {
  return Array.isArray(nodes) && nodes.some(node => node && (node.place !== undefined || node.anchors !== undefined));
}

function trackToolUsageMetrics(toolName, toolInput, tracker) {
  tracker.toolsByName[toolName] = (tracker.toolsByName[toolName] ?? 0) + 1;
  if (toolName === 'scene_look') {
    if (toolInput?.camera === 'auto' || toolInput?.camera?.mode === 'nbv') {
      tracker.nbvCalls += 1;
    }
    if (toolInput?.overlays === true || (Array.isArray(toolInput?.overlays) && toolInput.overlays.length > 0)) {
      tracker.overlayCalls += 1;
    }
    if (typeof toolInput?.view === 'string' && toolInput.view !== 'beauty') {
      tracker.viewPassCalls[toolInput.view] = (tracker.viewPassCalls[toolInput.view] ?? 0) + 1;
    }
  } else if (toolName === 'scene_review') {
    const shots = Array.isArray(toolInput?.shots) ? toolInput.shots : [];
    if (shots.some(shot => shot?.nbv === true || isPlainObject(shot?.nbv) || shot?.camera === 'auto' || shot?.camera?.mode === 'nbv')) {
      tracker.nbvCalls += 1;
    }
    if (toolInput?.overlays === true || (Array.isArray(toolInput?.overlays) && toolInput.overlays.length > 0)) {
      tracker.overlayCalls += 1;
    }
    for (const shot of shots) {
      if (typeof shot?.view === 'string' && shot.view !== 'beauty') {
        tracker.viewPassCalls[shot.view] = (tracker.viewPassCalls[shot.view] ?? 0) + 1;
      }
    }
    for (const viewName of Array.isArray(toolInput?.views) ? toolInput.views : []) {
      if (typeof viewName === 'string' && viewName !== 'beauty') {
        tracker.viewPassCalls[viewName] = (tracker.viewPassCalls[viewName] ?? 0) + 1;
      }
    }
  } else if (toolName === 'scene_create') {
    if (toolInput?.recipe?.schemaVersion === 2 || hasV2ConstraintsInNodes(toolInput?.recipe?.nodes)) {
      tracker.v2ConstraintCalls += 1;
    }
  } else if (toolName === 'scene_apply') {
    const operations = Array.isArray(toolInput?.operations) ? toolInput.operations : [];
    const usesV2 = operations.some(operation => (
      operation?.node?.place !== undefined
      || operation?.place !== undefined
      || operation?.node?.anchors !== undefined
      || operation?.anchors !== undefined
      || operation?.node?.geo !== undefined
      || operation?.geo !== undefined
    ));
    if (usesV2) {
      tracker.v2ConstraintCalls += 1;
    }
  }
}

async function resolveOfflineMockHandler(offlineMockSpec, injectedHandler) {
  if (typeof injectedHandler === 'function') {
    return injectedHandler;
  }
  if (!offlineMockSpec) {
    return null;
  }
  const scriptData = typeof offlineMockSpec === 'string'
    ? JSON.parse(await readFile(resolve(offlineMockSpec), 'utf8'))
    : offlineMockSpec;
  return ({ task, turn }) => {
    const taskTurns = scriptData?.tasks?.[task.id] ?? scriptData?.[task.id] ?? scriptData?.turns;
    if (!Array.isArray(taskTurns) || turn >= taskTurns.length) {
      return {
        id: `mock-${task.id}-${turn}`,
        role: 'assistant',
        model: 'mock-vlm-1',
        stopReason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
        malformedToolCalls: [],
        usage: emptyTokenUsage(),
      };
    }
    const entry = taskTurns[turn];
    return {
      id: entry.id ?? `mock-${task.id}-${turn}`,
      role: 'assistant',
      model: entry.model ?? 'mock-vlm-1',
      stopReason: entry.stopReason ?? (entry.content?.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn'),
      content: Array.isArray(entry.content) ? entry.content : [{ type: 'text', text: String(entry.text ?? 'Done.') }],
      malformedToolCalls: [],
      usage: {
        inputTokens: entry.usage?.inputTokens ?? 120,
        outputTokens: entry.usage?.outputTokens ?? 40,
        cacheReadTokens: entry.usage?.cacheReadTokens ?? 0,
        cacheCreationTokens: entry.usage?.cacheCreationTokens ?? 0,
      },
    };
  };
}

/** Inspect generated mesh geometries in a procedural recipe via `scene.inspectMeshes` / `lintMesh`. */
export function inspectRecipeTopology(recipe) {
  if (!recipe || typeof recipe !== 'object') {
    return {
      ok: false,
      meshCount: 0,
      errorCount: 0,
      warningCount: 0,
      meanTopologyScore: 0,
      problemCounts: {},
      byCode: {},
    };
  }
  if (recipe.format === 'crucible.asset') {
    return {
      ok: true,
      meshCount: 0,
      errorCount: 0,
      warningCount: 0,
      meanTopologyScore: null,
      problemCounts: {},
      byCode: {},
      skipped: 'asset-recipe',
    };
  }
  const bvhCache = createSceneBvhCache();
  const scene = createAgentScene(recipe, {}, { bvhCache });
  const inspected = scene.inspectMeshes();
  const meshes = Array.isArray(inspected?.meshes) ? inspected.meshes : [];
  const problemCounts = {};
  const byCode = {};
  let errorCount = 0;
  let warningCount = 0;
  let scoreSum = 0;
  let ok = true;

  for (const meshReport of meshes) {
    if (!meshReport.ok) {
      ok = false;
    }
    scoreSum += Number(meshReport.topologyScore ?? 0);
    for (const problem of meshReport.problems ?? []) {
      const count = Number(problem.count ?? 1);
      problemCounts[problem.kind] = (problemCounts[problem.kind] ?? 0) + count;
      const mappedCode = TOPOLOGY_CODE_MAP[problem.kind] ?? problem.kind.toUpperCase().replace(/-/g, '_');
      byCode[mappedCode] = (byCode[mappedCode] ?? 0) + count;
      if (problem.severity === 'error') {
        errorCount += 1;
      } else {
        warningCount += 1;
      }
    }
  }

  return {
    ok,
    meshCount: meshes.length,
    errorCount,
    warningCount,
    meanTopologyScore: meshes.length > 0 ? Number((scoreSum / meshes.length).toFixed(4)) : 0,
    problemCounts,
    byCode,
  };
}

/**
 * Score one completed benchmark attempt across task accuracy, physical plausibility (`runSceneGate`),
 * topology health (`inspectMeshes` / `lintMesh`), repair curve (`fixRounds`), visual usage, and token cost.
 */
export async function scoreRunResult({
  task,
  recipe,
  steps = [],
  toolsByName = {},
  toolCalls = steps.length,
  toolErrors = 0,
  imagesRead = 0,
  nbvCalls = 0,
  overlayCalls = 0,
  viewPassCalls = {},
  v2ConstraintCalls = 0,
  usage = emptyTokenUsage(),
  wallMs = 0,
}) {
  await ensureGradingEnginesLoaded();

  const isV2 = Boolean(task.v2Checks?.length) || task.suite === 'v2';
  let accuracy;
  if (!recipe) {
    const totalChecks = (task.checks?.length ?? 0) + (task.v2Checks?.length ?? 0);
    accuracy = {
      pass: false,
      passed: 0,
      total: totalChecks,
      passRatio: 0,
      results: [{ kind: 'export', pass: false, detail: 'no exported recipe' }],
    };
  } else {
    const graded = isV2
      ? await gradeV2Task(task, recipe, toolsByName)
      : await gradeRecipe(task, recipe, toolsByName);
    accuracy = {
      ...graded,
      passRatio: graded.total > 0 ? Number((graded.passed / graded.total).toFixed(4)) : 0,
    };
  }

  let physical;
  let topology;
  if (!recipe) {
    physical = {
      ok: false,
      clean: false,
      counts: { errors: 1, warnings: 0, suppressed: 0, total: 1 },
      byCode: {},
      penetrationCount: 0,
      floatingCount: 0,
      unstableComCount: 0,
      compilerErrorCount: 0,
      findings: [],
    };
    topology = {
      ok: false,
      meshCount: 0,
      errorCount: 0,
      warningCount: 0,
      meanTopologyScore: 0,
      problemCounts: {},
      byCode: {},
    };
  } else {
    try {
      let gate;
      if (recipe.format === 'crucible.asset') {
        gate = { ok: true, clean: true, counts: { errors: 0, warnings: 0, suppressed: 0, total: 0 }, findings: [] };
      } else {
        try {
          gate = gradeRecipeWithLinter(recipe, { rules: { unstableCom: true } });
        } catch (buildError) {
          const fallbackReport = runSceneGate(
            { recipe, parts: [], revision: 0, bvhCache: createSceneBvhCache() },
            { rules: { unstableCom: true } },
          );
          if (fallbackReport.findings.length > 0) {
            gate = {
              ok: fallbackReport.ok,
              clean: fallbackReport.counts.errors === 0 && fallbackReport.counts.warnings === 0,
              counts: fallbackReport.counts,
              findings: fallbackReport.findings,
            };
          } else {
            throw buildError;
          }
        }
      }
      const byCode = {};
      let compilerErrorCount = 0;
      for (const finding of gate.findings) {
        byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
        if (finding.stage === 'compiler' || COMPILER_FINDING_CODES.has(finding.code)) {
          compilerErrorCount += 1;
        }
      }
      physical = {
        ok: gate.ok,
        clean: gate.clean,
        counts: gate.counts,
        byCode,
        penetrationCount: byCode.PENETRATION ?? 0,
        floatingCount: byCode.FLOATING ?? 0,
        unstableComCount: byCode.UNSTABLE_COM ?? 0,
        compilerErrorCount,
        findings: gate.findings.map(finding => ({
          code: finding.code,
          severity: finding.severity,
          stage: finding.stage,
          node_id: finding.node_id ?? null,
          peer_node_id: finding.peer_node_id ?? null,
          message: finding.message,
        })),
      };
    } catch (error) {
      physical = {
        ok: false,
        clean: false,
        counts: { errors: 1, warnings: 0, suppressed: 0, total: 1 },
        byCode: { SCENE_BUILD_ERROR: 1 },
        penetrationCount: 0,
        floatingCount: 0,
        unstableComCount: 0,
        compilerErrorCount: 1,
        findings: [{ code: 'SCENE_BUILD_ERROR', severity: 'error', stage: 'compiler', node_id: null, peer_node_id: null, message: error.message }],
      };
    }

    try {
      topology = inspectRecipeTopology(recipe);
    } catch (error) {
      topology = {
        ok: false,
        meshCount: 0,
        errorCount: 1,
        warningCount: 0,
        meanTopologyScore: 0,
        problemCounts: {},
        byCode: { TOPOLOGY_INSPECT_ERROR: 1 },
        error: error.message,
      };
    }
  }

  const fixRounds = countFixRounds(steps, { isRender: isMcpRender, isWrite: isMcpWrite });
  const inputTokens = Number(usage.inputTokens ?? 0);
  const outputTokens = Number(usage.outputTokens ?? 0);
  const cacheReadTokens = Number(usage.cacheReadTokens ?? 0);
  const cacheCreationTokens = Number(usage.cacheCreationTokens ?? 0);
  const totalTokens = inputTokens + outputTokens;
  const viewPassesUsed = Object.keys(viewPassCalls).sort();

  return {
    pass: accuracy.pass,
    passed: accuracy.passed,
    total: accuracy.total,
    passRatio: accuracy.passRatio,
    failed: accuracy.results.filter(result => !result.pass).map(result => `${result.label ?? result.kind}: ${result.detail}`),
    accuracy,
    physical,
    topology,
    fixRounds,
    toolCalls,
    toolErrors,
    toolsByName,
    imagesRead,
    nbvCalls,
    overlayCalls,
    viewPassesUsed,
    viewPassCalls,
    v2ConstraintCalls,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    totalTokens,
    wallMs: Math.round(wallMs),
    wallSeconds: Number((wallMs / 1000).toFixed(2)),
  };
}

/** Run one task attempt through a routed provider (or offline mock) and a local/mock MCP server. */
export async function runProviderTask({
  task,
  attempt = 1,
  routePlan,
  options,
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  mcpClientFactory = createCrucibleMcpClient,
  mockTurnHandler = null,
  signal = null,
  now = Date.now,
  sleep,
}) {
  const startedAt = now();
  const steps = [];
  const tracker = {
    toolCalls: 0,
    toolErrors: 0,
    toolsByName: {},
    imagesRead: 0,
    nbvCalls: 0,
    overlayCalls: 0,
    viewPassCalls: {},
    v2ConstraintCalls: 0,
  };
  const totalUsage = emptyTokenUsage();
  let exportedRecipe = null;
  let finalText = '';
  let turns = 0;
  let routeUsed = routePlan.routes[0];
  let errorMessage = null;
  let tempAssetWorkingDir = null;
  let assetsDir = null;
  let mcpClient = null;

  try {
    if (task.assets) {
      tempAssetWorkingDir = await mkdtemp(join(tmpdir(), 'crucible-provider-task-'));
      assetsDir = join(tempAssetWorkingDir, 'assets');
      await mkdir(assetsDir, { recursive: true });
      await copyFile(join(repository, 'tests', 'fixtures', 'RobotExpressive.glb'), join(assetsDir, 'robot.glb'));
    }
    const serverArgs = buildMcpServerArgs({
      backend: options.backend,
      linter: options.linter,
      v2: options.v2,
      nbv: options.nbv,
      tools: options.tools,
      assetsDir,
    });
    const askUserEnv = askUserEnvironment(task);
    const mcpEnvironment = {
      ...withoutCredentialVariables(environment, [
        ...Object.values(BUILT_IN_PROVIDERS),
        ...routePlan.routes,
      ]),
      ...(askUserEnv ?? {}),
    };
    mcpClient = await mcpClientFactory({
      backend: options.backend,
      tools: options.tools,
      assetsDir: assetsDir ?? undefined,
      serverArgs,
      environment: mcpEnvironment,
    });

    const enabledToolSet = new Set((mcpClient.tools ?? []).map(tool => tool.name));
    const text = taskPrompt(task);
    const openingPrompt = task.ownPreamble ? text : `${PROMPT_PREAMBLE}\n\n${text}`;
    const messages = [{ role: 'user', content: openingPrompt }];

    for (let turn = 0; turn < options.maxTurns; turn += 1) {
      turns = turn + 1;
      const prunedMessages = pruneOlderImagesInMessages(messages, options.maxImages);
      let assistantPayload;
      if (mockTurnHandler) {
        assistantPayload = await mockTurnHandler({
          turn,
          task,
          attempt,
          messages: prunedMessages,
          rawTools: mcpClient.rawTools,
          anthropicTools: mcpClient.tools,
          route: routeUsed,
          options,
        });
        addTokenUsage(totalUsage, assistantPayload?.usage);
      } else {
        // Call Crucible's shared routed transport (supporting Anthropic, OpenAI Responses, and Gemini OpenAI-format).
        const routedTurn = await callRoutedModel({
          routes: routePlan.routes,
          messages: prunedMessages,
          rawTools: mcpClient.rawTools,
          anthropicTools: mcpClient.tools,
          maxTokens: options.maxTokens,
          stream: false,
          timeoutMs: options.timeout * 1000,
          signal,
          environment,
          storeOptions,
          fetchImplementation,
          now,
          sleep,
        });
        routeUsed = routedTurn.routeUsed;
        addTokenUsage(totalUsage, routedTurn.usage);
        assistantPayload = routedTurn.payload;
      }

      const assistantContent = Array.isArray(assistantPayload?.content) ? assistantPayload.content : [];
      messages.push({ role: 'assistant', content: assistantContent });

      const toolUseBlocks = assistantContent.filter(block => block?.type === 'tool_use');
      if (toolUseBlocks.length === 0) {
        finalText = assistantContent
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text)
          .join('\n');
        break;
      }

      const toolResultBlocks = [];
      for (const toolUse of toolUseBlocks) {
        if (toolUse.malformed) {
          tracker.toolCalls += 1;
          tracker.toolErrors += 1;
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: toolUse.parseError ?? 'Malformed tool arguments.' }],
          });
          continue;
        }

        const toolName = toolUse.name;
        const toolInput = isPlainObject(toolUse.input) ? toolUse.input : {};
        tracker.toolCalls += 1;

        if (enabledToolSet.size > 0 && !enabledToolSet.has(toolName)) {
          tracker.toolErrors += 1;
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: `Tool "${toolName}" is not enabled in this session.` }],
          });
          continue;
        }

        steps.push({ name: toolName, input: toolInput });
        trackToolUsageMetrics(toolName, toolInput, tracker);

        const mcpResult = await mcpClient.callTool(toolName, toolInput);
        if (mcpResult?.isError) {
          tracker.toolErrors += 1;
        }
        const mappedBlocks = mapMcpContentToToolResultBlocks(mcpResult);
        if (mappedBlocks.some(block => block.type === 'image')) {
          tracker.imagesRead += 1;
        }
        if (toolName === 'scene_export_recipe' && !mcpResult?.isError) {
          const payload = parseToolResultPayload(mcpResult);
          const candidateRecipe = payload?.recipe ?? payload;
          if (isPlainObject(candidateRecipe) && candidateRecipe.format) {
            exportedRecipe = candidateRecipe;
          }
        }

        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          is_error: Boolean(mcpResult?.isError),
          content: mappedBlocks,
        });
      }

      messages.push({ role: 'user', content: toolResultBlocks });
    }
  } catch (error) {
    errorMessage = error.message;
  } finally {
    if (mcpClient) {
      await mcpClient.close();
    }
    if (tempAssetWorkingDir) {
      await rm(tempAssetWorkingDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
    }
  }

  const wallMs = Math.max(0, now() - startedAt);
  const scored = await scoreRunResult({
    task,
    recipe: exportedRecipe,
    steps,
    toolsByName: tracker.toolsByName,
    toolCalls: tracker.toolCalls,
    toolErrors: tracker.toolErrors,
    imagesRead: tracker.imagesRead,
    nbvCalls: tracker.nbvCalls,
    overlayCalls: tracker.overlayCalls,
    viewPassCalls: tracker.viewPassCalls,
    v2ConstraintCalls: tracker.v2ConstraintCalls,
    usage: totalUsage,
    wallMs,
  });

  return {
    task: task.id,
    suite: task.suite ?? 'v1',
    kind: task.kind ?? 'scene',
    attempt,
    provider: routeUsed?.name ?? routePlan.primaryProvider,
    model: routeUsed?.model ?? routePlan.primaryModel,
    format: routeUsed?.format ?? 'mock',
    turns,
    finalText,
    ...(errorMessage ? { error: errorMessage } : {}),
    ...scored,
  };
}

/** Aggregate run records across accuracy, linter plausibility, topology, visual usage, and token cost. */
export function summarizeProviderBench(records, {
  runs = 1,
  ablation = { linter: 'on', v2: 'on', nbv: 'on' },
  label = 'provider-bench',
  provider = 'anthropic',
  model = null,
  suite = 'all',
  maxCostUsd = null,
  stoppedByCostCap = false,
} = {}) {
  const baseTotals = benchTotals(records, runs);
  const count = records.length;
  const meanOf = selector => (count > 0 ? Number((records.reduce((sum, item) => sum + selector(item), 0) / count).toFixed(3)) : 0);

  const linterByCode = {};
  const topologyByCode = {};
  const viewPassesTotal = {};
  let linterCleanCount = 0;
  let penetrationTotal = 0;
  let floatingTotal = 0;
  let unstableComTotal = 0;
  let compilerErrorTotal = 0;
  let topologyOkCount = 0;
  let totalWallMs = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;

  for (const record of records) {
    if (record.physical?.clean) {
      linterCleanCount += 1;
    }
    penetrationTotal += record.physical?.penetrationCount ?? 0;
    floatingTotal += record.physical?.floatingCount ?? 0;
    unstableComTotal += record.physical?.unstableComCount ?? 0;
    compilerErrorTotal += record.physical?.compilerErrorCount ?? 0;
    for (const [code, codeCount] of Object.entries(record.physical?.byCode ?? {})) {
      linterByCode[code] = (linterByCode[code] ?? 0) + codeCount;
    }

    if (record.topology?.ok) {
      topologyOkCount += 1;
    }
    for (const [code, codeCount] of Object.entries(record.topology?.byCode ?? {})) {
      topologyByCode[code] = (topologyByCode[code] ?? 0) + codeCount;
    }
    for (const [viewName, calls] of Object.entries(record.viewPassCalls ?? {})) {
      viewPassesTotal[viewName] = (viewPassesTotal[viewName] ?? 0) + calls;
    }
    totalWallMs += record.wallMs ?? 0;
    totalInputTokens += record.inputTokens ?? 0;
    totalOutputTokens += record.outputTokens ?? 0;
    totalTokens += record.totalTokens ?? 0;
    estimatedCostUsd += estimateTokenCostUsd({
      model: record.model ?? model,
      inputTokens: record.inputTokens ?? 0,
      outputTokens: record.outputTokens ?? 0,
    });
  }

  return {
    label,
    provider,
    model,
    suite,
    ablation,
    runsPerTask: runs,
    maxCostUsd,
    stoppedByCostCap,
    ...baseTotals,
    meanTaskPassRatio: meanOf(record => record.passRatio ?? 0),
    meanFixRounds: meanOf(record => record.fixRounds ?? 0),
    meanNbvCalls: meanOf(record => record.nbvCalls ?? 0),
    meanOverlayCalls: meanOf(record => record.overlayCalls ?? 0),
    meanV2ConstraintCalls: meanOf(record => record.v2ConstraintCalls ?? 0),
    viewPassesTotal,
    linterSummary: {
      cleanCount: linterCleanCount,
      cleanRate: count > 0 ? Number((linterCleanCount / count).toFixed(3)) : 0,
      penetrationTotal,
      floatingTotal,
      unstableComTotal,
      compilerErrorTotal,
      byCode: linterByCode,
    },
    topologySummary: {
      meshOkCount: topologyOkCount,
      meshOkRate: count > 0 ? Number((topologyOkCount / count).toFixed(3)) : 0,
      byCode: topologyByCode,
    },
    tokens: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      totalTokens,
      meanTotalTokens: count > 0 ? Math.round(totalTokens / count) : 0,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
      totalWallMs,
      meanWallMs: count > 0 ? Math.round(totalWallMs / count) : 0,
    },
  };
}

/** Compare two or more ablation benchmark summaries side by side. */
export function compareAblations(summaries = []) {
  const rows = summaries.map(summary => ({
    label: summary.label,
    provider: summary.provider,
    model: summary.model,
    linter: summary.ablation?.linter ?? 'on',
    v2: summary.ablation?.v2 ?? 'on',
    nbv: summary.ablation?.nbv ?? 'on',
    passAt1: summary.passAt1 ?? 0,
    linterCleanRate: summary.linterSummary?.cleanRate ?? 0,
    penetrationTotal: summary.linterSummary?.penetrationTotal ?? 0,
    floatingTotal: summary.linterSummary?.floatingTotal ?? 0,
    meanFixRounds: summary.meanFixRounds ?? 0,
    meanTotalTokens: summary.tokens?.meanTotalTokens ?? 0,
    meanWallMs: summary.tokens?.meanWallMs ?? 0,
  }));
  const baseline = rows[0] ?? null;
  const deltas = baseline
    ? rows.slice(1).map(candidate => ({
        label: candidate.label,
        passAt1Delta: Number((candidate.passAt1 - baseline.passAt1).toFixed(3)),
        linterCleanRateDelta: Number((candidate.linterCleanRate - baseline.linterCleanRate).toFixed(3)),
        penetrationDelta: candidate.penetrationTotal - baseline.penetrationTotal,
        floatingDelta: candidate.floatingTotal - baseline.floatingTotal,
        fixRoundsDelta: Number((candidate.meanFixRounds - baseline.meanFixRounds).toFixed(3)),
        tokensDelta: candidate.meanTotalTokens - baseline.meanTotalTokens,
      }))
    : [];
  return { rows, deltas };
}

/** Run the full multi-provider benchmark from parsed options or CLI arguments. */
export async function runProviderBench(rawOptions, {
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  mcpClientFactory = createCrucibleMcpClient,
  mockTurnHandler = null,
  signal = null,
  now = Date.now,
  sleep,
  writeResults = true,
} = {}) {
  const options = Array.isArray(rawOptions) ? parseProviderBenchArguments(rawOptions) : rawOptions;
  if (options.help) {
    return { help: true };
  }

  const tasks = selectSuiteTasks({ suite: options.suite, tasks: options.tasks });
  const resolvedMockHandler = await resolveOfflineMockHandler(options.offlineMock, mockTurnHandler);
  const effectiveProvider = resolvedMockHandler && !options.provider ? 'mock' : options.provider;
  const routePlan = await resolveBenchRoutePlan({
    provider: effectiveProvider,
    model: options.model,
    modelExplicit: options.modelExplicit,
    environment,
    storeOptions,
  });

  if (options.dryRun) {
    const serverArgs = buildMcpServerArgs({
      backend: options.backend,
      linter: options.linter,
      v2: options.v2,
      nbv: options.nbv,
      tools: options.tools,
    });
    const primaryRoute = routePlan.routes[0];
    const openaiCompatibleTools = toOpenAiToolDefinitions([]);
    const responsesCompatibleTools = toOpenAiResponsesToolDefinitions([]);
    const openAiMessagesSample = convertMessagesToOpenAi([{ role: 'user', content: 'preview' }]);
    return {
      dryRun: true,
      label: options.label,
      provider: routePlan.primaryProvider,
      model: routePlan.primaryModel,
      suite: options.suite,
      ablation: { linter: options.linter, v2: options.v2, nbv: options.nbv },
      runsPerTask: options.runs,
      concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
      maxCostUsd: options.maxCostUsd ?? null,
      tasks: tasks.map(task => task.id),
      routes: routePlan.routes.map(route => (
        route.format === 'mock'
          ? { provider: route.name, format: route.format, model: route.model, baseUrl: route.baseUrl, credentialReady: true }
          : summarizeRoute(route, environment)
      )),
      serverArgs,
      wirePreview: {
        primaryFormat: primaryRoute.format,
        openAiToolsCount: openaiCompatibleTools.length,
        responsesToolsCount: responsesCompatibleTools.length,
        openAiMessagesSampleCount: openAiMessagesSample.length,
      },
    };
  }

  const jobs = [];
  for (let attempt = 1; attempt <= options.runs; attempt += 1) {
    for (const task of tasks) {
      jobs.push({ task, attempt });
    }
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, MAX_CONCURRENCY));
  const maxCostUsd = options.maxCostUsd ?? null;
  const orderedRecords = new Array(jobs.length);
  let nextJobIndex = 0;
  let cumulativeCostUsd = 0;
  let stoppedByCostCap = false;

  async function runWorker() {
    while (nextJobIndex < jobs.length) {
      if (maxCostUsd !== null && cumulativeCostUsd >= maxCostUsd) {
        stoppedByCostCap = true;
        return;
      }
      const jobIndex = nextJobIndex;
      nextJobIndex += 1;
      const { task, attempt } = jobs[jobIndex];
      const record = await runProviderTask({
        task,
        attempt,
        routePlan,
        options,
        environment,
        storeOptions,
        fetchImplementation,
        mcpClientFactory,
        mockTurnHandler: resolvedMockHandler,
        signal,
        now,
        sleep,
      });
      orderedRecords[jobIndex] = record;
      cumulativeCostUsd += estimateTokenCostUsd({
        model: record.model ?? routePlan.primaryModel,
        inputTokens: record.inputTokens ?? 0,
        outputTokens: record.outputTokens ?? 0,
      });
    }
  }

  const workerCount = Math.min(concurrency, jobs.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  const records = orderedRecords.filter(Boolean);

  const summary = summarizeProviderBench(records, {
    runs: options.runs,
    ablation: { linter: options.linter, v2: options.v2, nbv: options.nbv },
    label: options.label,
    provider: routePlan.primaryProvider,
    model: routePlan.primaryModel,
    suite: options.suite,
    maxCostUsd,
    stoppedByCostCap,
  });

  const payload = {
    bench: options.label,
    date: new Date(now()).toISOString(),
    provider: routePlan.primaryProvider,
    model: routePlan.primaryModel,
    suite: options.suite,
    ablation: { linter: options.linter, v2: options.v2, nbv: options.nbv },
    runsPerTask: options.runs,
    concurrency,
    maxCostUsd,
    stoppedByCostCap,
    tasks: tasks.map(task => task.id),
    summary,
    records,
  };

  if (writeResults) {
    const outPath = options.out ?? defaultOutputPath(options.label);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
    payload.outPath = outPath;
  }

  return payload;
}

const USAGE_TEXT = `Usage: node bench/agent-modeling/provider-runner.mjs [options]
Options:
  --provider <name>      anthropic | openai | gemini | openrouter | crucible | mock (default anthropic)
  --model <id>           Model ID or alias for the chosen provider
  --linter on|off        Geometry linter ablation flag (default on)
  --v2 on|off            crucible.scene v2 & constraints ablation flag (default on)
  --nbv on|off           Next-Best-View camera solver ablation flag (default on)
  --suite v1|v2|all      Task suite selection (default all)
  --tasks <csv>          Comma-separated task IDs
  --runs <n>             Repetitions per task (default 1)
  --concurrency <n>      Parallel task workers from 1 to 8 (default 1)
  --max-cost-usd <n>     Stop scheduling new runs once estimated token spend hits n USD
  --backend cpu|gpu      Preview renderer backend (default gpu)
  --max-turns <n>        Maximum agent turns per task (default 30)
  --label <name>         Output label (default provider-bench)
  --offline-mock <path>  Offline mock JSON script for deterministic runs
  --out <path>           Custom JSON summary output path
  --dry-run              Print resolved route, tasks, and MCP args without running
  --json                 Emit JSON output`;

async function main() {
  const options = parseProviderBenchArguments(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE_TEXT);
    return;
  }
  const result = await runProviderBench(options);
  if (options.json || options.dryRun) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const { summary } = result;
  console.log(`${summary.provider}/${summary.model} [${summary.label}] linter=${summary.ablation.linter} v2=${summary.ablation.v2} nbv=${summary.ablation.nbv}`);
  console.log(`pass@1=${Math.round((summary.passAt1 ?? 0) * 100)}% (${summary.runs} runs), linterClean=${Math.round(summary.linterSummary.cleanRate * 100)}%, meanFixRounds=${summary.meanFixRounds}, tokens=${summary.tokens.totalTokens}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(`provider-runner: ${error.message}`);
    process.exitCode = 1;
  }
}

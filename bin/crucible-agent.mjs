// Headless AI agent CLI (`crucible agent`) driving `crucible-mcp` through pluggable AI routing.
import { randomUUID } from 'node:crypto';
import { PART_GUIDANCE, stageEffort, preparePartCall, completeParts } from './crucible-part-preview.mjs';
import { readReference, REFERENCE_GUIDANCE, validateReference, referenceFrame } from './crucible-reference-image.mjs';
import { buildGuidance, planningPrompt, referencePlan } from './crucible-reference-plan.mjs';
import { createReferenceMeter } from './crucible-reference-fit.mjs';
import { reviewBeforeDelivery } from './crucible-visual-review.mjs';
import { createRenderProgress, completedRenderReceipt } from './crucible-render-progress.mjs';
import { createToolDiscovery } from './crucible-tool-discovery.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_MANAGED_MODEL_ALIAS,
  MANAGED_MODEL_ALIASES,
  MAX_FALLBACKS,
  VALID_API_FORMATS,
  readProvidersConfig,
  resolveRouteChain,
  summarizeRoute,
  withoutCredentialVariables,
} from './crucible-ai-providers.mjs';
import {
  VALID_EFFORT_LEVELS,
  addTokenUsage,
  callRoutedModel,
  createAbortError,
  emptyTokenUsage,
} from './crucible-ai-transport.mjs';
import {
  ACCOUNTS_WEB_URL,
  extractCreditsRemaining,
  fetchUsage,
  getValidAccessToken,
  isPromoSuppressed,
} from './crucible-auth.mjs';
import {
  MUTATING_TOOL_NAMES,
  createCrucibleMcpClient,
  parseToolResultPayload,
  resolveAgentToolSelection,
  writeBytesAtomically,
  writeJsonAtomically,
} from './crucible-mcp-client.mjs';
import { buildTurnLimitMessage, buildWrapUpNotice, shouldSendWrapUpNotice } from './crucible-agent-wrap-up.mjs';
import { BRANCHES_FILE_ENVIRONMENT_VARIABLE, branchesFilePathFor } from '../src/agent-branches-file.js';
import packageMetadata from '../package.json' with { type: 'json' };

export const DEFAULT_MODEL_ALIAS = DEFAULT_MANAGED_MODEL_ALIAS;
export const DEFAULT_MAX_TURNS = 30;
export const MAX_ALLOWED_TURNS = 60;
export const DEFAULT_MAX_TOKENS = 16000;
export const MIN_MAX_TOKENS = 256;
export const MAX_ALLOWED_TOKENS = 64000;
export const DEFAULT_TIMEOUT_SECONDS = 120;
export const MIN_TIMEOUT_SECONDS = 10;
export const MAX_TIMEOUT_SECONDS = 600;
export const DEFAULT_MAX_IMAGES = 2;
export const MAX_ALLOWED_IMAGES = 10;
export const MIN_MEMORY_MIB = 32;
export const MAX_MEMORY_MIB = 4096;
export const MAX_PROMPT_FILE_BYTES = 64 * 1024;
export const SESSION_SCHEMA_VERSION = 1;
export const STEP_LABEL_MAX_LENGTH = 120;
export const STEP_NODE_ID_MAX_LENGTH = 200;
export const NOTICE_TEXT_MAX_LENGTH = 300;
export const OMITTED_IMAGE_PLACEHOLDER = '[Previous preview image omitted to save context tokens]';
export const MODEL_ALIASES = MANAGED_MODEL_ALIASES;

export const AGENT_USAGE = `Usage: crucible agent "<prompt>" [--prompt-file <path|->] [--scene <in.cru>] [--out <out.cru>] [--provider <name>] [--model <name>] [--effort low|medium|high] [--base-url <url>] [--api-format anthropic|openai|openai-responses] [--api-key-env <VAR>] [--fallback <provider[:model]>] [--attribution] [--tools <preset|csv>] [--defer-tools] [--visual-review] [--staged] [--adaptive-effort] [--reference <image.png|image.jpg>] [--review-effort low|medium|high] [--assets <dir>] [--packs <dir|none>] [--audio <dir>] [--memory <32..4096>] [--gpu-queue <cmd>] [--max-images <0..10>] [--max-tokens <256..64000>] [--timeout <10..600>] [--session <file.json>] [--render <out.png>] [--export-glb <out.glb>] [--export-web <out-dir>] [--events] [--no-stream] [--dry-run] [--max-turns <1..60>] [--backend cpu|gpu] [--jobs <dir>] [--json] [--quiet] [--debug]`;

const AGENT_VALUE_FLAGS = new Set([
  '--scene',
  '--out',
  '--model',
  '--effort',
  '--review-effort',
  '--reference',
  '--timeout',
  '--max-tokens',
  '--max-turns',
  '--backend',
  '--jobs',
  '--provider',
  '--base-url',
  '--api-format',
  '--api-key-env',
  '--fallback',
  '--tools',
  '--assets',
  '--packs',
  '--audio',
  '--memory',
  '--gpu-queue',
  '--render',
  '--export-glb',
  '--export-web',
  '--session',
  '--prompt-file',
  '--max-images',
]);
const AGENT_SWITCH_FLAGS = new Set(['--json', '--events', '--no-stream', '--quiet', '--attribution', '--dry-run', '--debug', '--defer-tools', '--visual-review', '--staged', '--adaptive-effort']);

/** Resolve a managed Crucible model alias (`haiku`, `sonnet`, `opus`) or pass an explicit model ID through. */
export function resolveModelId(modelName = DEFAULT_MODEL_ALIAS) {
  if (typeof modelName !== 'string' || !modelName.trim()) {
    throw new TypeError('--model: pass a model alias (haiku, sonnet, opus) or a model ID.');
  }
  const trimmed = modelName.trim();
  return MODEL_ALIASES[trimmed] ?? trimmed;
}

function parseIntegerOption(flagName, value, minimum, maximum) {
  const parsed = /^-?\d+$/.test(String(value)) ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new RangeError(`${flagName} must be a whole number from ${minimum} to ${maximum}, got "${value}".`);
  }
  return parsed;
}

/** Parse `crucible agent` CLI arguments and validate routing/runtime flags. */
export function parseAgentArguments(argumentList) {
  const options = {
    prompt: null,
    promptFile: null,
    scene: null,
    out: null,
    model: DEFAULT_MODEL_ALIAS,
    modelExplicit: false,
    effort: undefined,
    maxTurns: DEFAULT_MAX_TURNS,
    maxTokens: DEFAULT_MAX_TOKENS,
    timeout: DEFAULT_TIMEOUT_SECONDS,
    maxImages: DEFAULT_MAX_IMAGES,
    backend: 'gpu',
    jobs: null,
    tools: 'core',
    assets: null,
    packs: null,
    audio: null,
    memory: null,
    gpuQueue: null,
    render: null,
    exportGlb: null,
    exportWeb: null,
    session: null,
    provider: undefined,
    baseUrl: undefined,
    apiFormat: undefined,
    apiKeyEnv: undefined,
    fallbacks: [],
    attribution: undefined,
    dryRun: false,
    json: false,
    events: false,
    noStream: false,
    quiet: false,
    debug: false,
    help: false,
  };
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      return options;
    }
    if (AGENT_SWITCH_FLAGS.has(argument)) {
      if (argument === '--dry-run') {
        options.dryRun = true;
      } else if (argument === '--attribution') {
        options.attribution = true;
      } else if (argument === '--visual-review') {
        options.visualReview = true;
      } else if (argument === '--adaptive-effort') {
        options.adaptiveEffort = true;
      } else if (argument === '--defer-tools') {
        options.deferTools = true;
      } else if (argument === '--no-stream') {
        options.noStream = true;
      } else {
        options[argument.slice(2)] = true;
      }
      continue;
    }
    if (AGENT_VALUE_FLAGS.has(argument)) {
      const value = argumentList[index + 1];
      if (value === undefined || (value.startsWith('--') && argument !== '--prompt-file')) {
        throw new TypeError(`${argument}: pass a value after ${argument}.`);
      }
      index += 1;
      if (argument === '--max-turns') {
        options.maxTurns = parseIntegerOption('--max-turns', value, 1, MAX_ALLOWED_TURNS);
      } else if (argument === '--max-images') {
        options.maxImages = parseIntegerOption('--max-images', value, 0, MAX_ALLOWED_IMAGES);
      } else if (argument === '--memory') {
        options.memory = parseIntegerOption('--memory', value, MIN_MEMORY_MIB, MAX_MEMORY_MIB);
      } else if (argument === '--timeout') {
        options.timeout = parseIntegerOption('--timeout', value, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
      } else if (argument === '--max-tokens') {
        options.maxTokens = parseIntegerOption('--max-tokens', value, MIN_MAX_TOKENS, MAX_ALLOWED_TOKENS);
      } else if (argument === '--reference') {
        if (!value.trim()) throw new TypeError('Pass a local file to --reference.');
        options.reference = value;
      } else if (argument === '--effort' || argument === '--review-effort') {
        if (!VALID_EFFORT_LEVELS.includes(value)) {
          throw new TypeError(`${argument} must be one of ${VALID_EFFORT_LEVELS.join(', ')}, got "${value}".`);
        }
        if (argument === '--review-effort') options.reviewEffort = value;
        else options.effort = value;
      } else if (argument === '--backend') {
        if (value !== 'cpu' && value !== 'gpu') {
          throw new TypeError(`--backend must be cpu or gpu, got "${value}".`);
        }
        options.backend = value;
      } else if (argument === '--model') {
        options.model = value;
        options.modelExplicit = true;
      } else if (argument === '--base-url') {
        options.baseUrl = value;
      } else if (argument === '--api-format') {
        if (!VALID_API_FORMATS.includes(value)) {
          throw new TypeError(`--api-format must be one of ${VALID_API_FORMATS.join(', ')}, got "${value}".`);
        }
        options.apiFormat = value;
      } else if (argument === '--api-key-env') {
        options.apiKeyEnv = value;
      } else if (argument === '--fallback') {
        if (options.fallbacks.length >= MAX_FALLBACKS) {
          throw new RangeError(`--fallback supports at most ${MAX_FALLBACKS} entries.`);
        }
        options.fallbacks.push(value);
      } else if (argument === '--tools') {
        resolveAgentToolSelection(value);
        options.tools = value;
      } else if (argument === '--gpu-queue') {
        options.gpuQueue = value;
      } else if (argument === '--export-glb') {
        options.exportGlb = value;
      } else if (argument === '--export-web') {
        options.exportWeb = value;
      } else if (argument === '--prompt-file') {
        if (!value || !value.trim()) {
          throw new TypeError('--prompt-file: pass a readable file path or "-" for stdin.');
        }
        options.promptFile = value;
      } else {
        options[argument.slice(2)] = value;
      }
      continue;
    }
    if (argument === '--') {
      const remaining = argumentList.slice(index + 1);
      if (remaining.length !== 1 || options.prompt !== null) {
        throw new TypeError('After "--" pass exactly one prompt string in quotes, and no prompt before it.');
      }
      options.prompt = remaining[0];
      break;
    }
    if (argument.startsWith('--')) {
      throw new TypeError(`${argument}: unknown option for crucible agent. A prompt that starts with "--" goes after a lone "--".`);
    }
    if (options.prompt === null) {
      options.prompt = argument;
    } else {
      throw new TypeError(`Unexpected argument "${argument}": pass one prompt string in quotes.`);
    }
  }
  if (options.events && options.json) {
    throw new TypeError('--events and --json cannot be combined; choose one output format.');
  }
  if (options.prompt !== null && options.promptFile !== null) {
    throw new TypeError('Pass either a prompt string or --prompt-file, not both.');
  }
  if ((!options.prompt || !options.prompt.trim()) && !options.promptFile) {
    throw new TypeError('Pass a prompt string or --prompt-file <path>, such as: crucible agent "Create a studio-lit ceramic mug".');
  }
  if (options.visualReview && (!options.render || !options.maxImages || options.maxTurns < 2)) {
    throw new TypeError('--visual-review requires --render <out.png>, --max-images at least 1 and --max-turns at least 2.');
  }
  options.modelId = resolveModelId(options.model);
  options.outPath = resolve(options.out ?? options.scene ?? 'scene.cru');
  options.renderPath = options.render ? resolve(options.render) : null;
  if (options.visualReview && [options.outPath, options.scene, options.session].filter(Boolean).some(path => resolve(path) === options.renderPath)) {
    throw new Error('--visual-review needs a separate --render PNG path. Keep the editable scene and session files distinct.');
  }
  options.exportGlbPath = options.exportGlb ? resolve(options.exportGlb) : null;
  options.exportWebPath = options.exportWeb ? resolve(options.exportWeb) : null;
  options.sessionPath = options.session ? resolve(options.session) : null;
  validateReference(options);
  return options;
}

export function signedOutAgentMessage(noPromo) {
  if (noPromo) {
    return `You are not signed in to Crucible. Run \`crucible auth login\` (${ACCOUNTS_WEB_URL}) to sign in, or connect your own agent with \`crucible-mcp\`.`;
  }
  return `You are not signed in to Crucible. Run \`crucible auth login\` (${ACCOUNTS_WEB_URL}) to get 250 free credits, no card needed. You can also connect your own agent free with \`crucible-mcp\`.`;
}

export function outOfCreditsMessage(noPromo) {
  if (noPromo) {
    return `Your Crucible account is out of credits (HTTP 402). Manage your account at ${ACCOUNTS_WEB_URL}/account, or connect your own agent with \`crucible-mcp\`.`;
  }
  return `Your Crucible account is out of credits (HTTP 402). Add credits at ${ACCOUNTS_WEB_URL}/account, or connect your own agent free with \`crucible-mcp\`.`;
}

function stableJsonStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => stableJsonStringify(item)).join(',')}]`;
  }
  const entries = Object.keys(value)
    .sort()
    .map(key => `${JSON.stringify(key)}:${stableJsonStringify(value[key])}`);
  return `{${entries.join(',')}}`;
}

/** Convert MCP tool content items (`text` and base64 `image`) into canonical Anthropic tool result blocks. */
export function mapMcpContentToToolResultBlocks(mcpResult) {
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

function extractAssistantText(contentBlocks) {
  const list = Array.isArray(contentBlocks) ? contentBlocks : [];
  return list
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim())
    .filter(Boolean)
    .join('\n\n');
}

function countMessageImages(messages) {
  let total = 0;
  for (const message of messages) {
    if (!message || message.role !== 'user' || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (block?.type === 'image') {
        total += 1;
      } else if (block?.type === 'tool_result' && Array.isArray(block.content)) {
        for (const inner of block.content) {
          if (inner?.type === 'image') {
            total += 1;
          }
        }
      }
    }
  }
  return total;
}

/** Return a non-mutating copy of `messages` keeping only the newest `maxImages` image blocks. */
export function pruneOlderImagesInMessages(messages, maxImages = DEFAULT_MAX_IMAGES) {
  const list = Array.isArray(messages) ? messages : [];
  const limit = Number.isFinite(maxImages) ? Math.max(0, Math.floor(maxImages)) : DEFAULT_MAX_IMAGES;
  const totalImages = countMessageImages(list);
  const keepFromIndex = Math.max(0, totalImages - limit);
  let seenImages = 0;

  const mapBlock = block => {
    if (!block || typeof block !== 'object') {
      return block;
    }
    if (block.type === 'image') {
      const imageIndex = seenImages;
      seenImages += 1;
      return imageIndex < keepFromIndex
        ? { type: 'text', text: OMITTED_IMAGE_PLACEHOLDER }
        : block;
    }
    if (block.type === 'tool_result' && Array.isArray(block.content)) {
      return {
        ...block,
        content: block.content.map(inner => {
          if (inner?.type === 'image') {
            const imageIndex = seenImages;
            seenImages += 1;
            return imageIndex < keepFromIndex
              ? { type: 'text', text: OMITTED_IMAGE_PLACEHOLDER }
              : inner;
          }
          return inner;
        }),
      };
    }
    return block;
  };

  return list.map(message => {
    if (!message || message.role !== 'user' || !Array.isArray(message.content)) {
      return message;
    }
    return {
      ...message,
      content: message.content.map(mapBlock),
    };
  });
}

async function readStreamText(stream, maxBytes) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    totalBytes += bufferChunk.length;
    if (totalBytes > maxBytes) {
      throw new RangeError(`--prompt-file stdin exceeds the ${maxBytes} byte limit.`);
    }
    chunks.push(bufferChunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Read a prompt string from a UTF-8 file or `-` (stdin), enforcing `MAX_PROMPT_FILE_BYTES`. */
export async function readPromptFromSource(promptFilePath, { stdin = process.stdin } = {}) {
  let text;
  if (promptFilePath === '-') {
    text = await readStreamText(stdin, MAX_PROMPT_FILE_BYTES);
  } else {
    const resolvedPath = resolve(promptFilePath);
    let raw;
    try {
      raw = await readFile(resolvedPath);
    } catch (error) {
      throw new Error(`Could not read --prompt-file ${resolvedPath}: ${error.message}`);
    }
    if (raw.length > MAX_PROMPT_FILE_BYTES) {
      throw new RangeError(`--prompt-file ${resolvedPath} exceeds the ${MAX_PROMPT_FILE_BYTES} byte limit.`);
    }
    text = raw.toString('utf8');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new TypeError('--prompt-file is empty. Provide non-whitespace prompt instructions.');
  }
  return trimmed;
}

/** Load an existing `crucible agent --session` file, or return `null` when missing. */
export async function loadAgentSessionFile(sessionPath) {
  const resolvedPath = resolve(sessionPath);
  let rawText;
  try {
    rawText = await readFile(resolvedPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return null;
    }
    throw new Error(`Could not read --session file ${resolvedPath}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new TypeError(`--session file ${resolvedPath} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== SESSION_SCHEMA_VERSION || !Array.isArray(parsed.messages)) {
    throw new TypeError(`--session file ${resolvedPath} must be a schema v${SESSION_SCHEMA_VERSION} session object with a messages array.`);
  }
  return parsed;
}

/** Persist a lightweight, image-pruned `crucible agent --session` history atomically. */
export async function saveAgentSessionFile(sessionPath, state) {
  return writeJsonAtomically(sessionPath, {
    version: SESSION_SCHEMA_VERSION,
    updatedAt: state.updatedAt ?? new Date().toISOString(),
    provider: state.provider,
    model: state.model,
    outPath: state.outPath,
    tools: state.tools,
    messages: pruneOlderImagesInMessages(state.messages, 0),
  });
}

function boundedStepText(value, longest) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.slice(0, longest).trim() || undefined;
}

const SIMPLE_TOOL_STEP_LABELS = Object.freeze({
  scene_look: 'Inspected scene view',
  scene_review: 'Reviewed scene angles',
  scene_fit_look: 'Fitted scene look',
  scene_inspect: 'Inspected scene',
  scene_capabilities: 'Checked capabilities',
  scene_asset_catalog: 'Checked asset catalog',
  scene_checkpoint: 'Saved checkpoint',
  scene_restore: 'Restored checkpoint',
  scene_release_checkpoint: 'Released checkpoint',
  scene_export_glb: 'Exported GLB',
  scene_export_web: 'Exported web build',
  scene_export_recipe: 'Exported scene recipe',
  scene_dispose: 'Disposed scene',
  scene_render_submit: 'Submitted render job',
  scene_render_status: 'Checked render job status',
  scene_render_result: 'Collected render job result',
  scene_render_cancel: 'Cancelled render job',
  scene_render_release: 'Released render job',
});

function summarizeSingleSceneOperation(operation) {
  if (!operation || typeof operation !== 'object') {
    return { label: 'Updated scene', nodeId: undefined };
  }
  const operationType = operation.type;
  const nodeId = boundedStepText(operation.id ?? operation.nodeId ?? operation.node?.id, STEP_NODE_ID_MAX_LENGTH);
  if (operationType === 'add-node') {
    const addedId = boundedStepText(operation.node?.id, STEP_NODE_ID_MAX_LENGTH);
    return { label: addedId ? `Added ${addedId}` : 'Added node', nodeId: addedId };
  }
  if (operationType === 'update-node') {
    return { label: nodeId ? `Updated ${nodeId}` : 'Updated node', nodeId };
  }
  if (operationType === 'remove-node') {
    return { label: nodeId ? `Removed ${nodeId}` : 'Removed node', nodeId };
  }
  if (operationType === 'duplicate-node') {
    const duplicateId = boundedStepText(operation.newId ?? operation.id, STEP_NODE_ID_MAX_LENGTH);
    return { label: duplicateId ? `Duplicated ${duplicateId}` : 'Duplicated node', nodeId: duplicateId };
  }
  if (operationType === 'set-material') {
    const materialId = boundedStepText(operation.id ?? operation.material?.id, 60);
    return { label: materialId ? `Updated material ${materialId}` : 'Updated material', nodeId: undefined };
  }
  if (operationType === 'set-environment') {
    return { label: 'Updated lighting and sky', nodeId: undefined };
  }
  if (operationType === 'set-camera') {
    return { label: 'Updated camera', nodeId: undefined };
  }
  if (operationType === 'set-motion') {
    return { label: 'Updated animation', nodeId: undefined };
  }
  if (operationType === 'set-effects') {
    return { label: 'Updated post effects', nodeId: undefined };
  }
  return { label: operationType ? `Applied ${operationType}` : 'Updated scene', nodeId };
}

/** Map an MCP tool call into a Studio Agent card `{ label, nodeId? }` step event payload. */
export function describeToolStep(toolName, toolInput = {}, parsedPayload = null) {
  let label = SIMPLE_TOOL_STEP_LABELS[toolName];
  let nodeId;

  if (!label && toolName === 'scene_create') {
    const nodes = Array.isArray(toolInput?.recipe?.nodes) ? toolInput.recipe.nodes : [];
    label = 'Created scene';
    if (nodes.length === 1) {
      nodeId = boundedStepText(nodes[0]?.id, STEP_NODE_ID_MAX_LENGTH);
    }
  } else if (!label && toolName === 'scene_create_asset') {
    const assetId = boundedStepText(toolInput?.assetId ?? toolInput?.id, 60);
    label = assetId ? `Loaded asset ${assetId}` : 'Loaded asset';
    const firstNode = Array.isArray(parsedPayload?.inspection?.nodes) ? parsedPayload.inspection.nodes[0]?.id : undefined;
    nodeId = boundedStepText(firstNode, STEP_NODE_ID_MAX_LENGTH);
  } else if (!label && toolName === 'scene_apply') {
    const operations = Array.isArray(toolInput?.operations) ? toolInput.operations : [];
    if (operations.length === 1) {
      ({ label, nodeId } = summarizeSingleSceneOperation(operations[0]));
    } else if (operations.length > 1) {
      label = `Applied ${operations.length} scene edits`;
      const firstSummary = summarizeSingleSceneOperation(operations[0]);
      nodeId = firstSummary.nodeId;
    } else {
      label = 'Applied scene edits';
    }
  } else if (!label && (toolName === 'mesh_edit' || toolName === 'mesh_stack')) {
    const targetId = boundedStepText(toolInput?.target ?? toolInput?.geometryId ?? toolInput?.id, STEP_NODE_ID_MAX_LENGTH);
    const prefix = toolName === 'mesh_stack' ? 'Updated modifiers' : 'Edited mesh';
    label = targetId ? `${prefix} on ${targetId}` : prefix;
    nodeId = targetId;
  } else if (!label) {
    label = `Ran ${toolName}`;
  }

  return {
    label: boundedStepText(label, STEP_LABEL_MAX_LENGTH) ?? 'Updated scene',
    ...(nodeId ? { nodeId } : {}),
  };
}

function buildStatusEventPayload(activeRoute, routePlan, options) {
  const models = routePlan.routes.slice(0, 16).map(route => ({
    id: `${route.name}:${route.model}`.slice(0, 120),
    label: String(route.model).slice(0, 48),
    provider: String(route.label ?? route.name).slice(0, 40),
  }));
  return {
    type: 'status',
    model: String(activeRoute.model).slice(0, 40),
    provider: String(activeRoute.label ?? activeRoute.name).slice(0, 40),
    modelId: `${activeRoute.name}:${activeRoute.model}`.slice(0, 120),
    ...(options.effort ? { effort: options.effort } : {}),
    mode: String(options.tools ?? 'core').slice(0, 40),
    ...(models.length > 0 ? { models } : {}),
  };
}

function buildEffectiveToolSpec(options) {
  const baseSelection = resolveAgentToolSelection(options.tools ?? 'core');
  if (baseSelection.allowAll) {
    return baseSelection;
  }
  const extraTools = [];
  if (options.renderPath) {
    extraTools.push('scene_look');
  }
  if (options.exportGlbPath) {
    extraTools.push('scene_export_glb');
  }
  if (options.exportWebPath) {
    extraTools.push('scene_export_web');
  }
  if (extraTools.length === 0) {
    return baseSelection;
  }
  return resolveAgentToolSelection([options.tools ?? 'core', ...extraTools].join(','));
}

function formatDryRunSummary(result) {
  const lines = ['Crucible agent dry-run:'];
  result.routes.forEach((route, index) => {
    const label = index === 0 ? 'primary' : `fallback ${index}`;
    const credText = route.credentialReady
      ? `ready (${route.credentialSource})`
      : `missing (${route.apiKeyEnv ?? 'oauth'})`;
    lines.push(`  [${label}] ${route.provider} | ${route.format} | model=${route.model} | ${route.baseUrl} | auth=${credText}`);
  });
  lines.push(`Output recipe: ${result.outPath}`);
  lines.push(`Tools spec: ${result.tools}`);
  if (result.visualReview) lines.push('Visual review: inspect each PNG before saving, up to two repairs');
  if (result.reference) lines.push(`The provider receives ${result.reference} for drafting, any initial measurements and each inspection.`);
  if (result.adaptiveEffort) lines.push('Adaptive effort requests high for measurements and retries, low otherwise. Explicit settings take priority.');
  if (result.reviewEffort) lines.push(`Review reasoning effort is ${result.reviewEffort}.`);
  if (result.deferTools) lines.push('Tool schemas: on demand through load_tools');
  lines.push(`Enabled tools (${result.enabledTools.length}): ${result.enabledTools.join(', ')}`);
  if (result.renderPath) {
    lines.push(`Post-run render: ${result.renderPath}`);
  }
  if (result.exportGlbPath) {
    lines.push(`Post-run GLB: ${result.exportGlbPath}`);
  }
  if (result.exportWebPath) {
    lines.push(`Post-run web: ${result.exportWebPath}`);
  }
  if (result.sessionPath) {
    lines.push(`Session file: ${result.sessionPath}`);
  }
  return lines.join('\n');
}

const DEBUG_TEXT_MAX_LENGTH = 200;

/** The host a route calls, without its path, query or any credentials written into the URL. */
function describeRouteHost(route) {
  if (route.managedProxy) {
    return 'the Crucible proxy';
  }
  try {
    return new URL(route.baseUrl).host;
  } catch {
    return 'an unreadable base URL';
  }
}

/** One --debug line for a model request: where it went, how it ended and how long it took. */
export function describeRouteAttempt(event, turn) {
  const target = `turn ${turn} model ${event.provider} ${event.model} attempt ${event.attempt}`;
  const duration = typeof event.durationMs === 'number' ? ` in ${event.durationMs} ms` : '';
  if (event.ok) {
    const firstToken = typeof event.ttftMs === 'number' ? `, first token after ${event.ttftMs} ms` : '';
    return `${target}: ok${duration}${firstToken}`;
  }
  const next = event.retrying ? ', retrying' : event.failingOver ? ', failing over' : '';
  return `${target}: failed (${event.status})${duration}${next}: ${String(event.error ?? '').slice(0, DEBUG_TEXT_MAX_LENGTH)}`;
}

function firstToolText(mcpResult) {
  const textBlock = Array.isArray(mcpResult?.content) ? mcpResult.content.find(block => typeof block?.text === 'string') : null;
  return (textBlock?.text ?? 'no message').replace(/\s+/g, ' ').slice(0, DEBUG_TEXT_MAX_LENGTH);
}

/** Execute one headless agent session from prompt through MCP tool calls and atomic recipe export. */
export async function runAgentSession(options, {
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  createMcpClient = createCrucibleMcpClient,
  createMeter = createReferenceMeter,
  mcpClientOptions = {},
  progress = console.error,
  onEvent = null,
  onTextDelta = null,
  signal = null,
  stdin = process.stdin,
  now = Date.now,
  sleep,
} = {}) {
  const emitEvent = event => {
    if (typeof onEvent === 'function' && event && typeof event === 'object') {
      onEvent(event);
    }
  };
  const noPromo = isPromoSuppressed(environment);
  const mergedStoreOptions = { environment, ...storeOptions };
  const promptText = options.promptFile
    ? await readPromptFromSource(options.promptFile, { stdin })
    : options.prompt;
  const toolSelection = buildEffectiveToolSpec(options);
  const storedProviderProfiles = await readProvidersConfig(mergedStoreOptions)
    .then(config => Object.values(config.providers))
    .catch(() => []);
  const routePlan = await resolveRouteChain({
    provider: options.provider,
    model: options.model,
    modelExplicit: Boolean(options.modelExplicit),
    baseUrl: options.baseUrl,
    apiFormat: options.apiFormat,
    apiKeyEnv: options.apiKeyEnv,
    fallbacks: options.fallbacks,
    attribution: options.attribution,
    environment,
    storeOptions: mergedStoreOptions,
  });

  if (options.dryRun) {
    let hasOAuthSession = false;
    if (routePlan.routes.some(route => route.managedProxy)) {
      try {
        const tokenResult = await getValidAccessToken({
          environment,
          storeOptions: mergedStoreOptions,
          fetchImplementation,
          now,
        });
        hasOAuthSession = Boolean(tokenResult?.token);
      } catch {
        hasOAuthSession = false;
      }
    }
    return {
      ok: true,
      dryRun: true,
      routes: routePlan.routes.map(route => summarizeRoute(route, environment, { hasOAuthSession })),
      prompt: promptText,
      scene: options.scene ?? null,
      outPath: options.outPath,
      tools: options.tools ?? 'core',
      enabledTools: toolSelection.allowAll ? ['full'] : [...toolSelection.allowedNames],
      deferTools: Boolean(options.deferTools),
      ...(options.staged ? { staged: true } : {}),
      ...(options.adaptiveEffort ? { adaptiveEffort: true } : {}),
      ...(options.visualReview ? { visualReview: true, reference: options.reference, reviewEffort: options.reviewEffort } : {}),
      mcpOptions: {
        assets: options.assets ?? null,
        packs: options.packs ?? null,
        audio: options.audio ?? null,
        memory: options.memory ?? null,
        gpuQueue: options.gpuQueue ?? null,
      },
      effort: options.effort ?? null,
      timeout: options.timeout ?? DEFAULT_TIMEOUT_SECONDS,
      maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      renderPath: options.renderPath ?? null,
      exportGlbPath: options.exportGlbPath ?? null,
      exportWebPath: options.exportWebPath ?? null,
      sessionPath: options.sessionPath ?? null,
    };
  }

  const report = message => {
    if (!options.quiet && !options.json && !options.events) {
      progress(message);
    }
  };
  // --debug lines go to stderr in every output mode, so --json and --events keep a clean stdout. They carry timings,
  // names, hosts and statuses, never a key, a token or the prompt.
  const traceStartedAt = performance.now();
  const trace = message => {
    if (options.debug) {
      progress(`[debug +${((performance.now() - traceStartedAt) / 1000).toFixed(2)}s] ${message}`);
    }
  };

  if (signal?.aborted) {
    emitEvent(buildStatusEventPayload(routePlan.routes[0], routePlan, options));
    emitEvent({ type: 'stopped' });
    return {
      ok: false,
      stopped: true,
      runId: randomUUID(),
      provider: routePlan.primaryProvider,
      model: routePlan.primaryModel,
      tools: options.tools ?? 'core',
      turns: 0,
      toolCalls: 0,
      text: '',
      outPath: options.outPath,
      recipeUpdated: false,
      renderedPath: null,
      exportedGlbPath: null,
      exportedWebPath: null,
      sessionPath: options.sessionPath ?? null,
      creditsRemaining: null,
      costUsd: null,
      usage: emptyTokenUsage(),
      routeHistory: [],
    };
  }

  const priorSession = options.sessionPath ? await loadAgentSessionFile(options.sessionPath) : null;
  let temporaryJobsDirectory = null;
  if ((options.exportGlbPath || options.exportWebPath) && !options.jobs) {
    temporaryJobsDirectory = await mkdtemp(join(tmpdir(), 'crucible-agent-jobs-'));
  }

  const runId = randomUUID();
  let mcpClient = null;

  let activeSessionId = null;
  let recipeUpdated = false;
  let turns = 0;
  let toolCalls = 0;
  let lastCallSignature = null;
  let consecutiveIdenticalCount = 0;
  let pollingActiveJob = false;
  let lastRouteUsed = routePlan.routes[0];
  let lastManagedSession = null;
  const totalUsage = emptyTokenUsage();
  const reviewUsage = emptyTokenUsage();
  const planningUsage = emptyTokenUsage();
  let planningMs = 0;
  let plan;
  let meter;
  let reviewModelMs = 0;
  const routeHistory = [];
  let totalReportedCostUsd = 0;
  let hasReportedCost = false;
  let finalText = '';

  const shouldStream = !options.noStream && (Boolean(options.events) || typeof onTextDelta === 'function');
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const timeoutMs = (options.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000;

  try {
    emitEvent(buildStatusEventPayload(lastRouteUsed, routePlan, options));
    trace(`crucible ${packageMetadata.version}, node ${process.version}, ${process.platform} ${process.arch}, run ${runId}`);
    for (const [routeIndex, route] of routePlan.routes.entries()) {
      trace(`route ${routeIndex + 1}: ${route.name} ${route.model} (${route.format}) at ${describeRouteHost(route)}`);
    }
    const serverStartedAt = performance.now();
    // A session that needs a refresh gets it while the scene server starts, not before the first model request.
    // A failure is left for that request, which reports it the usual way.
    const reference = options.reference ? await readReference(options.reference) : null;
    const frame = referenceFrame(reference);
    if (reference) meter = await createMeter(reference);
    const sessionReady = routePlan.routes[0]?.managedProxy
      ? getValidAccessToken({ environment, storeOptions: mergedStoreOptions, fetchImplementation, now }).catch(() => null)
      : null;
    mcpClient = await createMcpClient({
      backend: options.backend,
      jobsDir: options.jobs ?? temporaryJobsDirectory ?? undefined,
      tools: toolSelection.allowAll ? 'full' : toolSelection.allowedNames.join(','),
      assetsDir: options.assets ?? undefined,
      packsDir: options.packs ?? undefined,
      audioDir: options.audio ?? undefined,
      memoryMiB: options.memory ?? undefined,
      gpuQueue: options.gpuQueue ?? undefined,
      // The scene server and the browser it starts render scenes; model keys and the session token stay in this process.
      environment: { ...withoutCredentialVariables(environment, [...routePlan.routes, ...storedProviderProfiles]), [BRANCHES_FILE_ENVIRONMENT_VARIABLE]: branchesFilePathFor(options.outPath) },
      ...mcpClientOptions,
    });

    await sessionReady;
    const enabledToolSet = new Set((mcpClient.tools ?? []).map(tool => tool.name));
    trace(`scene server ready in ${Math.round(performance.now() - serverStartedAt)} ms with ${enabledToolSet.size} tools`);
    if (options.visualReview) {
      const required = ['scene_look', 'scene_apply', 'scene_export_recipe'];
      if (reference) required.push('scene_restore');
      if (options.staged) required.push('scene_create', 'scene_dispose');
      for (const name of required) {
        if (!enabledToolSet.has(name)) throw new Error(`--visual-review needs ${name}. Enable it with --tools core.`);
      }
    }
    let openingText = promptText;
    const resumeScenePath = options.scene ?? priorSession?.outPath ?? null;
    if (resumeScenePath) {
      let shouldOpen = Boolean(options.scene);
      if (!shouldOpen && priorSession?.outPath) {
        try {
          await readFile(priorSession.outPath, 'utf8');
          shouldOpen = true;
        } catch {
          shouldOpen = false;
        }
      }
      if (shouldOpen) {
        const opened = await mcpClient.openScene(resumeScenePath);
        activeSessionId = opened.sessionId;
        openingText = `${opened.digest}\n\nUser request: ${promptText}`;
      }
    }

    if (options.visualReview) {
      openingText += '\nPrepare the editable draft. The host handles image review, repairs and PNG delivery after your final response. Do not submit render jobs or export files.';
    }
    if (reference) {
      openingText += '\n' + REFERENCE_GUIDANCE;
    }
    const messages = [
      ...(priorSession?.messages ?? []),
      { role: 'user', content: reference ? [{ type: 'text', text: openingText }, reference] : openingText },
    ];

    const renderProgress = createRenderProgress(enabledToolSet, stableJsonStringify);
    let renderSessionId = activeSessionId;
    const shortLook = options.deferTools && mcpClient.rawTools?.some(tool =>
      tool.name === 'scene_look' && tool.inputSchema?.properties?.response_format?.enum?.includes('concise'));
    const discovery = options.deferTools ? createToolDiscovery(mcpClient.rawTools, messages) : null;
    const saveSession = async () => {
      if (options.sessionPath) {
        await saveAgentSessionFile(options.sessionPath, {
          updatedAt: new Date(now()).toISOString(),
          provider: lastRouteUsed?.name ?? routePlan.primaryProvider,
          model: lastRouteUsed?.model ?? routePlan.primaryModel,
          outPath: options.outPath,
          tools: options.tools ?? 'core',
          messages,
        });
      }
    };

    async function askModel(modelMessages, phase = 'draft', difficult = false) {
      const reviewing = phase !== 'draft';
      if (signal?.aborted) throw createAbortError();
      if (turns >= options.maxTurns) {
        await saveSession();
        throw new Error('No turns left for visual review. Raise --max-turns and reopen the saved .cru draft.');
      }
      turns += 1;
      const requestStarted = performance.now();
      const routedTurn = await callRoutedModel({
        routes: routePlan.routes,
        messages: modelMessages,
        ...(reviewing ? { requireVision: true } : discovery?.definitions() ?? { rawTools: mcpClient.rawTools, anthropicTools: mcpClient.tools }),
        maxTokens,
        stream: shouldStream && !reviewing,
        effort: stageEffort(options, phase, difficult),
        allowTextFallback: !reference,
        timeoutMs,
        signal,
        onTextDelta: chunk => {
          if (!reviewing && typeof chunk === 'string' && chunk.length > 0) {
            emitEvent({ type: 'text', text: chunk });
            onTextDelta?.(chunk);
          }
        },
        runId,
        environment,
        storeOptions: mergedStoreOptions,
        fetchImplementation,
        now,
        sleep,
        noPromo,
        clientVersion: packageMetadata.version,
        signedOutMessageBuilder: signedOutAgentMessage,
        outOfCreditsMessageBuilder: outOfCreditsMessage,
        onRouteEvent: event => {
          trace(describeRouteAttempt(event, turns));
          if (!event.ok && event.failingOver) {
            const noticeText = `${event.provider} unavailable (${event.error}); failing over.`;
            report(`[route] ${noticeText}`);
            emitEvent({
              type: 'notice',
              kind: 'error',
              message: noticeText.slice(0, NOTICE_TEXT_MAX_LENGTH),
            });
          }
        },
      });

      if (routedTurn.routeUsed.name !== lastRouteUsed?.name || routedTurn.routeUsed.model !== lastRouteUsed?.model) {
        lastRouteUsed = routedTurn.routeUsed;
        emitEvent(buildStatusEventPayload(lastRouteUsed, routePlan, options));
      } else {
        lastRouteUsed = routedTurn.routeUsed;
      }
      if (routedTurn.proxyUrl && routedTurn.token) {
        lastManagedSession = { proxyUrl: routedTurn.proxyUrl, token: routedTurn.token };
      }
      addTokenUsage(totalUsage, routedTurn.usage);
      if (phase === 'plan') {
        addTokenUsage(planningUsage, routedTurn.usage);
        planningMs += performance.now() - requestStarted;
      } else if (reviewing) {
        addTokenUsage(reviewUsage, routedTurn.usage);
        reviewModelMs += performance.now() - requestStarted;
      }
      if (typeof routedTurn.costUsd === 'number' && Number.isFinite(routedTurn.costUsd)) {
        totalReportedCostUsd += routedTurn.costUsd;
        hasReportedCost = true;
      }
      routeHistory.push(...routedTurn.routeHistory);

      return routedTurn.payload;
    }

    // Leave room for creation, a handoff and all three inspections.
    const planFirst = reference && !activeSessionId && !priorSession && options.maxTurns >= 6;
    if (planFirst) {
      emitEvent({ type: 'step', label: 'Measuring the reference camera, lighting and parts' });
      const analysis = await askModel([{ role: 'user', content: [
        { type: 'text', text: planningPrompt(promptText, frame) }, reference,
      ] }], 'plan');
      plan = referencePlan(extractAssistantText(analysis.content), frame);
      if (!plan) trace('Reference measurements unavailable. Using image-guided drafting.');
    }
    if (reference) {
      openingText += '\n' + buildGuidance(plan);
      if (options.staged && options.maxTurns - turns >= 6) openingText += '\n' + PART_GUIDANCE + ' Hand off after building the main forms. The host requests part edits next.';
      messages.at(-1).content[0].text = openingText;
    }

    let draftRecipe;
    let rejectedBatch = false;
    const draftTurns = options.maxTurns - turns;
    for (let turn = 0; turn < draftTurns; turn += 1) {
      const modelMessages = pruneOlderImagesInMessages(messages, options.maxImages ?? DEFAULT_MAX_IMAGES);
      const assistantPayload = await askModel(modelMessages, 'draft', rejectedBatch);
      rejectedBatch = false;
      // The reference returns for each inspection. Avoid replaying it with every tool result.
      if (reference && turn === 0) messages.at(-1).content = openingText;
      const assistantContent = Array.isArray(assistantPayload?.content) ? assistantPayload.content : [];
      messages.push({ role: 'assistant', content: assistantContent });

      const toolUseBlocks = assistantContent.filter(block => block?.type === 'tool_use');
      if (toolUseBlocks.length === 0) {
        finalText = extractAssistantText(assistantContent);
        break;
      }

      const toolResultBlocks = [];
      for (const toolUse of toolUseBlocks) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        if (toolUse.malformed) {
          toolCalls += 1;
          report(`[turn ${turns}] invalid JSON arguments for ${toolUse.name}`);
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{
              type: 'text',
              text: `${toolUse.parseError} Pass a valid JSON object matching the ${toolUse.name} tool schema.`,
            }],
          });
          continue;
        }

        toolCalls += 1;
        const toolName = toolUse.name;
        const toolInput = toolUse.input && typeof toolUse.input === 'object' ? toolUse.input : {};
        const signature = `${toolName}:${stableJsonStringify(toolInput)}`;
        if (signature === lastCallSignature) {
          consecutiveIdenticalCount += 1;
        } else {
          lastCallSignature = signature;
          consecutiveIdenticalCount = 1;
        }

        const duplicate = toolName === 'scene_render_submit' && renderProgress.duplicate(toolInput, renderSessionId);
        if (duplicate) {
          report(`Kept existing render job ${duplicate.jobId}.`);
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: JSON.stringify(duplicate) }],
          });
          continue;
        }

        if (consecutiveIdenticalCount >= 3 && !(toolName === 'scene_render_status' && pollingActiveJob)) {
          report(`Blocked repeated call to ${toolName} (3 identical calls in a row).`);
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [
              {
                type: 'text',
                text: `Error: ${toolName} was called 3 times in a row with identical arguments. Change your arguments or choose a different step.`,
              },
            ],
          });
          continue;
        }

        if (discovery && toolName === 'load_tools') {
          const result = discovery.load(toolInput);
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: Boolean(result.isError),
            content: result.content,
          });
          continue;
        }

        if (options.visualReview && ['scene_render_submit', 'scene_export_web', 'scene_export_glb'].includes(toolName)) {
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: 'Finish the draft first. The CLI reviews the image before exporting.' }],
          });
          continue;
        }

        if (!enabledToolSet.has(toolName)) {
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: `Error: Tool "${toolName}" is not enabled in this session.` }],
          });
          continue;
        }

        if (discovery && !discovery.isVisible(toolName)) {
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: `Call load_tools with names: ["${toolName}"] before using this tool.` }],
          });
          continue;
        }

        report(`[turn ${turns}] ${toolName}`);
        const toolStartedAt = performance.now();
        const input = shortLook && toolName === 'scene_look' ? { response_format: 'concise', ...toolInput } : toolInput;
        const { request, hints } = options.staged ? preparePartCall(toolName, input,
          !input.sessionId || input.sessionId === activeSessionId ? draftRecipe : null) : { request: input, hints: [] };
        const mcpResult = await mcpClient.callTool(toolName, request);
        if (mcpResult.isError && options.staged && ['scene_create', 'scene_apply'].includes(toolName)) {
          rejectedBatch = true;
          if (hints.length && Array.isArray(mcpResult.content)) mcpResult.content.push({ type: 'text', text: hints.join(' ') });
        }
        trace(`turn ${turns} tool ${toolName}: ${mcpResult?.isError ? `error: ${firstToolText(mcpResult)}` : 'ok'} in ${Math.round(performance.now() - toolStartedAt)} ms`);
        let parsedPayload = null;
        if (!mcpResult?.isError) {
          parsedPayload = parseToolResultPayload(mcpResult);
          renderProgress.record(toolName, toolInput, parsedPayload, renderSessionId);
          if (toolInput.sessionId) renderSessionId = toolInput.sessionId;
          if ((toolName === 'scene_create' || toolName === 'scene_create_asset') && typeof parsedPayload?.sessionId === 'string') {
            activeSessionId = parsedPayload.sessionId;
            renderSessionId = activeSessionId;
          }
          if (toolName === 'scene_dispose') {
            activeSessionId = null;
            renderSessionId = null;
          }
          if (MUTATING_TOOL_NAMES.has(toolName)) {
            const saved = await mcpClient.exportAndWriteRecipe(options.outPath, { sessionId: activeSessionId });
            if (options.staged) draftRecipe = saved?.recipe;
            recipeUpdated = true;
          }
        }

        pollingActiveJob = toolName === 'scene_render_status' && ['queued', 'running', 'finalizing'].includes(parsedPayload?.state);
        const receipt = discovery && toolName === 'scene_render_status' && !toolInput.response_format && parsedPayload?.nextTool
          ? completedRenderReceipt(parsedPayload) : null;
        const stepSummary = describeToolStep(toolName, toolInput, parsedPayload);
        emitEvent({ type: 'step', ...stepSummary });

        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          is_error: Boolean(mcpResult?.isError),
          content: receipt ? [{ type: 'text', text: JSON.stringify(receipt) }] : mapMcpContentToToolResultBlocks(mcpResult),
        });
      }

      // Appended to the message about to be sent, so earlier messages and the cached prefix stay as they were.
      if (shouldSendWrapUpNotice({ turnIndex: turn + 1, maxTurns: draftTurns })) {
        toolResultBlocks.push({ type: 'text', text: buildWrapUpNotice({ turnIndex: turn + 1, maxTurns: draftTurns }) });
      }
      messages.push({ role: 'user', content: toolResultBlocks });

      if (turn === draftTurns - 1) {
        // The scene file already holds this run's edits; keep the conversation too, so --session can continue it.
        await saveSession();
        throw new Error(buildTurnLimitMessage({
          maxTurns: options.maxTurns,
          maxAllowedTurns: MAX_ALLOWED_TURNS,
          recipeUpdated,
          outPath: options.outPath,
          sessionPath: options.sessionPath,
        }));
      }
    }

    let visualReview;
    let renderedPath = null;
    let exportedGlbPath = null;
    let exportedWebPath = null;
    const hasPostRunOutputs = Boolean(options.renderPath || options.exportGlbPath || options.exportWebPath);
    if (hasPostRunOutputs) {
      if (!activeSessionId && !recipeUpdated && !options.scene) {
        throw new Error('Cannot write --render, --export-glb, or --export-web because no scene was created or loaded in this session.');
      }
      if (options.visualReview) {
        const reviewOptions = {
          frame, staged: options.staged,
          client: {
            rawTools: mcpClient.rawTools,
            callTool(name, args) {
              toolCalls += 1;
              return mcpClient.callTool(name, args);
            },
          },
          sessionId: activeSessionId,
          prompt: promptText,
          signal,
          plan,
          hasReference: Boolean(reference),
          meter,
          async decide({ text, image, revision, sheet, difficult }) {
            emitEvent({ type: 'step', label: `Reviewing PNG at revision ${revision}` });
            const response = await askModel([{ role: 'user', content: [
              { type: 'text', text },
              ...(reference && !sheet ? [reference] : []),
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: sheet ?? image.data } },
            ] }], 'inspect', difficult);
            return extractAssistantText(response.content);
          },
          async onCommit(revision) {
            await mcpClient.exportAndWriteRecipe(options.outPath, { sessionId: activeSessionId });
            recipeUpdated = true;
            emitEvent({ type: 'step', label: `Saved reviewed scene at revision ${revision}` });
          },
        };
        const parts = options.staged && options.maxTurns - turns >= 4
          ? await completeParts({ ...reviewOptions, frame: referenceFrame(reference, 480), attempts: Math.min(2, options.maxTurns - turns - 3) })
          : undefined;
        const reviewed = await reviewBeforeDelivery({ ...reviewOptions, focus: parts?.changed });
        signal?.throwIfAborted();
        renderedPath = await writeBytesAtomically(options.renderPath, Buffer.from(reviewed.image.data, 'base64'));
        visualReview = {
          ...(parts ? { parts } : {}),
          passes: reviewed.passes, revision: reviewed.revision, usage: reviewUsage, modelMs: Math.round(reviewModelMs),
          ...(planFirst ? { planning: { plan, usage: planningUsage, modelMs: Math.round(planningMs) } } : {}),
          ...(reviewed.selected !== undefined ? { selected: reviewed.selected } : {}),
        };
        const lastPass = reviewed.passes.at(-1).selected !== undefined
          ? reviewed.passes.at(-1) : reviewed.passes[reviewed.selected] ?? reviewed.passes.at(-1);
        const evidence = lastPass.unchangedImage
          ? 'The model accepted the PNG, but it is byte-identical to the image before the last edit. No visible change was verified.'
          : lastPass.evidence;
        const summary = `Visual review at revision ${reviewed.revision}: ${evidence}`;
        messages.at(-1).content.push({ type: 'text', text: summary });
        finalText = [finalText, summary].filter(Boolean).join('\n');
        if (shouldStream) onTextDelta?.('\n' + summary);
        emitEvent({ type: 'step', label: 'Saved reviewed PNG' });
      } else if (options.renderPath) {
        if (typeof mcpClient.renderPreview !== 'function') {
          throw new Error('Configured MCP client does not support --render.');
        }
        const rendered = await mcpClient.renderPreview(options.renderPath, { sessionId: activeSessionId });
        renderedPath = rendered.outPath;
        emitEvent({ type: 'step', label: 'Saved preview render' });
      }
      if (options.exportGlbPath) {
        if (typeof mcpClient.exportGlb !== 'function') {
          throw new Error('Configured MCP client does not support --export-glb.');
        }
        const exportedGlb = await mcpClient.exportGlb(options.exportGlbPath, { sessionId: activeSessionId });
        exportedGlbPath = exportedGlb.outPath;
        emitEvent({ type: 'step', label: 'Exported GLB file' });
      }
      if (options.exportWebPath) {
        if (typeof mcpClient.exportWeb !== 'function') {
          throw new Error('Configured MCP client does not support --export-web.');
        }
        const exportedWeb = await mcpClient.exportWeb(options.exportWebPath, { sessionId: activeSessionId });
        exportedWebPath = exportedWeb.outPath;
        emitEvent({ type: 'step', label: 'Exported web build' });
      }
    }

    await saveSession();

    let creditsRemaining = null;
    if (lastRouteUsed?.managedProxy && lastManagedSession) {
      try {
        const usage = await fetchUsage({
          proxyUrl: lastManagedSession.proxyUrl,
          token: lastManagedSession.token,
          fetchImplementation,
        });
        if (usage.ok) {
          creditsRemaining = extractCreditsRemaining(usage.data);
          const creditLimit = Number(usage.data?.creditsLimit ?? usage.data?.limit);
          const creditUsed = Number(usage.data?.creditsUsed ?? usage.data?.used);
          if (Number.isFinite(creditLimit) && creditLimit > 0 && Number.isFinite(creditUsed)) {
            emitEvent({ type: 'usage', used: creditUsed, limit: creditLimit, unit: 'credits' });
          }
        }
      } catch {
        // Optional usage summary must never fail a completed run.
      }
    }

    emitEvent({ type: 'done' });
    return {
      ok: true,
      stopped: false,
      runId,
      provider: lastRouteUsed?.name ?? routePlan.primaryProvider,
      model: lastRouteUsed?.model ?? routePlan.primaryModel,
      tools: options.tools ?? 'core',
      turns,
      toolCalls,
      text: finalText,
      outPath: options.outPath,
      recipeUpdated,
      renderedPath,
      ...(visualReview ? { visualReview } : {}),
      exportedGlbPath,
      exportedWebPath,
      sessionPath: options.sessionPath ?? null,
      creditsRemaining,
      costUsd: hasReportedCost ? Number(totalReportedCostUsd.toFixed(6)) : null,
      usage: totalUsage,
      routeHistory,
    };
  } catch (error) {
    if (error?.category === 'aborted' || signal?.aborted) {
      emitEvent({ type: 'stopped' });
      return {
        ok: false,
        stopped: true,
        runId,
        provider: lastRouteUsed?.name ?? routePlan.primaryProvider,
        model: lastRouteUsed?.model ?? routePlan.primaryModel,
        tools: options.tools ?? 'core',
        turns,
        toolCalls,
        text: finalText,
        outPath: options.outPath,
        recipeUpdated,
        renderedPath: null,
        exportedGlbPath: null,
        exportedWebPath: null,
        sessionPath: options.sessionPath ?? null,
        creditsRemaining: null,
        costUsd: hasReportedCost ? Number(totalReportedCostUsd.toFixed(6)) : null,
        usage: totalUsage,
        routeHistory,
      };
    }
    throw error;
  } finally {
    await meter?.close().catch(() => {});
    if (mcpClient) {
      await mcpClient.close();
    }
    if (temporaryJobsDirectory) {
      await rm(temporaryJobsDirectory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** CLI entry point for `crucible agent`. */
export async function runAgentCommand(argumentList, {
  log = console.log,
  error = console.error,
  stdoutWrite = null,
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  createMcpClient = createCrucibleMcpClient,
  mcpClientOptions = {},
  stdin = process.stdin,
  signal = null,
  installSignalHandlers = true,
  now = Date.now,
  sleep,
} = {}) {
  let options;
  try {
    options = parseAgentArguments(argumentList);
  } catch (parseError) {
    error(`crucible agent: ${parseError.message}\n${AGENT_USAGE}`);
    return 1;
  }
  if (options.help) {
    log(AGENT_USAGE);
    return 0;
  }

  let abortController = null;
  let activeSignal = signal;
  const detachHandlers = [];
  if (!activeSignal && installSignalHandlers && !options.dryRun) {
    abortController = new AbortController();
    activeSignal = abortController.signal;
    for (const signalName of ['SIGINT', 'SIGTERM']) {
      const handler = () => abortController.abort();
      process.on(signalName, handler);
      detachHandlers.push(() => process.off(signalName, handler));
    }
  }

  const canStreamStdout = typeof stdoutWrite === 'function' || log === console.log;
  const writeStdoutChunk = stdoutWrite ?? (chunk => process.stdout.write(chunk));
  let streamedChunksCount = 0;

  try {
    const result = await runAgentSession(options, {
      environment,
      storeOptions,
      fetchImplementation,
      createMcpClient,
      mcpClientOptions,
      progress: error,
      onEvent: options.events ? event => log(JSON.stringify(event)) : null,
      onTextDelta: !options.json && !options.events && !options.dryRun && !options.quiet && canStreamStdout
        ? chunk => {
            streamedChunksCount += 1;
            writeStdoutChunk(chunk);
          }
        : null,
      signal: activeSignal,
      stdin,
      now,
      sleep,
    });
    if (options.dryRun) {
      if (options.json) {
        log(JSON.stringify(result));
      } else {
        log(formatDryRunSummary(result));
      }
      return 0;
    }
    if (result.stopped) {
      if (options.json) {
        log(JSON.stringify(result));
      } else if (!options.events && !options.quiet) {
        if (streamedChunksCount > 0) {
          writeStdoutChunk('\n');
        }
        error('crucible agent: stopped.');
      }
      return 130;
    }
    if (options.events) {
      return 0;
    }
    if (options.json) {
      log(JSON.stringify(result));
      return 0;
    }
    if (streamedChunksCount > 0) {
      writeStdoutChunk('\n');
    } else if (result.text) {
      log(result.text);
    }
    if (!options.quiet) {
      if (result.recipeUpdated) {
        error(`Saved scene recipe to ${result.outPath}`);
      }
      if (result.renderedPath) {
        error(`Saved preview PNG to ${result.renderedPath}`);
      }
      if (result.exportedGlbPath) {
        error(`Saved GLB to ${result.exportedGlbPath}`);
      }
      if (result.exportedWebPath) {
        error(`Saved web build to ${result.exportedWebPath}`);
      }
      if (result.sessionPath) {
        error(`Saved session to ${result.sessionPath}`);
      }
      if (result.creditsRemaining !== null) {
        error(`Remaining credits: ${result.creditsRemaining} (${ACCOUNTS_WEB_URL}/account)`);
      }
      if (result.costUsd !== null) {
        error(`Gateway cost: $${result.costUsd}`);
      }
    }
    return 0;
  } catch (failure) {
    const failureText = String(failure?.message || 'Agent run failed.');
    if (options.events) {
      log(JSON.stringify({ type: 'error', message: failureText.slice(0, NOTICE_TEXT_MAX_LENGTH) }));
    } else if (options.json) {
      log(JSON.stringify({ ok: false, error: failureText }));
    } else {
      error(`crucible agent: ${failureText}`);
      if (!options.debug) {
        error('Run it again with --debug to see each model request and tool call with its timing.');
      }
    }
    return 1;
  } finally {
    for (const detach of detachHandlers) {
      detach();
    }
  }
}

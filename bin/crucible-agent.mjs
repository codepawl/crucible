// Headless AI agent CLI (`crucible agent`) driving `crucible-mcp` through pluggable AI routing.
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_MANAGED_MODEL_ALIAS,
  MANAGED_MODEL_ALIASES,
  MAX_FALLBACKS,
  VALID_API_FORMATS,
  resolveRouteChain,
  summarizeRoute,
} from './crucible-ai-providers.mjs';
import {
  addTokenUsage,
  callRoutedModel,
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
  writeJsonAtomically,
} from './crucible-mcp-client.mjs';
import packageMetadata from '../package.json' with { type: 'json' };

export const DEFAULT_MODEL_ALIAS = DEFAULT_MANAGED_MODEL_ALIAS;
export const DEFAULT_MAX_TURNS = 30;
export const MAX_ALLOWED_TURNS = 60;
export const DEFAULT_MAX_TOKENS = 16000;
export const DEFAULT_MAX_IMAGES = 2;
export const MAX_ALLOWED_IMAGES = 10;
export const MIN_MEMORY_MIB = 32;
export const MAX_MEMORY_MIB = 4096;
export const MAX_PROMPT_FILE_BYTES = 64 * 1024;
export const SESSION_SCHEMA_VERSION = 1;
export const OMITTED_IMAGE_PLACEHOLDER = '[Previous preview image omitted to save context tokens]';
export const MODEL_ALIASES = MANAGED_MODEL_ALIASES;

export const AGENT_USAGE = `Usage: crucible agent "<prompt>" [--prompt-file <path|->] [--scene <in.json>] [--out <out.json>] [--provider <name>] [--model <name>] [--base-url <url>] [--api-format anthropic|openai] [--api-key-env <VAR>] [--fallback <provider[:model]>] [--attribution] [--tools <preset|csv>] [--assets <dir>] [--packs <dir|none>] [--audio <dir>] [--memory <32..4096>] [--gpu-queue <cmd>] [--max-images <0..10>] [--session <file.json>] [--render <out.png>] [--export-glb <out.glb>] [--export-web <out-dir>] [--dry-run] [--max-turns <1..60>] [--backend cpu|gpu] [--jobs <dir>] [--json] [--quiet]`;

const AGENT_VALUE_FLAGS = new Set([
  '--scene',
  '--out',
  '--model',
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
const AGENT_SWITCH_FLAGS = new Set(['--json', '--quiet', '--attribution', '--dry-run']);

/** Resolve a managed Crucible model alias (`haiku`, `sonnet`, `opus`) or pass an explicit model ID through. */
export function resolveModelId(modelName = DEFAULT_MODEL_ALIAS) {
  if (typeof modelName !== 'string' || !modelName.trim()) {
    throw new TypeError('--model: pass a model alias (haiku, sonnet, opus) or a model ID.');
  }
  const trimmed = modelName.trim();
  return MODEL_ALIASES[trimmed] ?? trimmed;
}

function parseIntegerOption(flagName, value, minimum, maximum) {
  const parsed = Number(value);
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
    maxTurns: DEFAULT_MAX_TURNS,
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
    quiet: false,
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
    if (argument.startsWith('--')) {
      throw new TypeError(`${argument}: unknown option for crucible agent.`);
    }
    if (options.prompt === null) {
      options.prompt = argument;
    } else {
      throw new TypeError(`Unexpected argument "${argument}": pass one prompt string in quotes.`);
    }
  }
  if (options.prompt !== null && options.promptFile !== null) {
    throw new TypeError('Pass either a prompt string or --prompt-file, not both.');
  }
  if ((!options.prompt || !options.prompt.trim()) && !options.promptFile) {
    throw new TypeError('Pass a prompt string or --prompt-file <path>, such as: crucible agent "Create a studio-lit ceramic mug".');
  }
  options.modelId = resolveModelId(options.model);
  options.outPath = resolve(options.out ?? options.scene ?? 'scene.json');
  options.renderPath = options.render ? resolve(options.render) : null;
  options.exportGlbPath = options.exportGlb ? resolve(options.exportGlb) : null;
  options.exportWebPath = options.exportWeb ? resolve(options.exportWeb) : null;
  options.sessionPath = options.session ? resolve(options.session) : null;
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

/** Execute one headless agent session from prompt through MCP tool calls and atomic recipe export. */
export async function runAgentSession(options, {
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  createMcpClient = createCrucibleMcpClient,
  mcpClientOptions = {},
  progress = console.error,
  stdin = process.stdin,
  now = Date.now,
  sleep,
} = {}) {
  const noPromo = isPromoSuppressed(environment);
  const mergedStoreOptions = { environment, ...storeOptions };
  const promptText = options.promptFile
    ? await readPromptFromSource(options.promptFile, { stdin })
    : options.prompt;
  const toolSelection = buildEffectiveToolSpec(options);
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
      mcpOptions: {
        assets: options.assets ?? null,
        packs: options.packs ?? null,
        audio: options.audio ?? null,
        memory: options.memory ?? null,
        gpuQueue: options.gpuQueue ?? null,
      },
      renderPath: options.renderPath ?? null,
      exportGlbPath: options.exportGlbPath ?? null,
      exportWebPath: options.exportWebPath ?? null,
      sessionPath: options.sessionPath ?? null,
    };
  }

  const report = message => {
    if (!options.quiet && !options.json) {
      progress(message);
    }
  };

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
  let lastRouteUsed = routePlan.routes[0];
  let lastManagedSession = null;
  const totalUsage = emptyTokenUsage();
  const routeHistory = [];

  try {
    mcpClient = await createMcpClient({
      backend: options.backend,
      jobsDir: options.jobs ?? temporaryJobsDirectory ?? undefined,
      tools: toolSelection.allowAll ? 'full' : toolSelection.allowedNames.join(','),
      assetsDir: options.assets ?? undefined,
      packsDir: options.packs ?? undefined,
      audioDir: options.audio ?? undefined,
      memoryMiB: options.memory ?? undefined,
      gpuQueue: options.gpuQueue ?? undefined,
      environment,
      ...mcpClientOptions,
    });

    const enabledToolSet = new Set((mcpClient.tools ?? []).map(tool => tool.name));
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

    const messages = [
      ...(priorSession?.messages ?? []),
      { role: 'user', content: openingText },
    ];
    let finalText = '';

    for (let turn = 0; turn < options.maxTurns; turn += 1) {
      turns = turn + 1;
      const modelMessages = pruneOlderImagesInMessages(messages, options.maxImages ?? DEFAULT_MAX_IMAGES);
      const routedTurn = await callRoutedModel({
        routes: routePlan.routes,
        messages: modelMessages,
        rawTools: mcpClient.rawTools,
        anthropicTools: mcpClient.tools,
        maxTokens: DEFAULT_MAX_TOKENS,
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
          if (!event.ok && event.failingOver) {
            report(`[route] ${event.provider} unavailable (${event.error}); failing over.`);
          }
        },
      });

      lastRouteUsed = routedTurn.routeUsed;
      if (routedTurn.proxyUrl && routedTurn.token) {
        lastManagedSession = { proxyUrl: routedTurn.proxyUrl, token: routedTurn.token };
      }
      addTokenUsage(totalUsage, routedTurn.usage);
      routeHistory.push(...routedTurn.routeHistory);

      const assistantPayload = routedTurn.payload;
      const assistantContent = Array.isArray(assistantPayload?.content) ? assistantPayload.content : [];
      messages.push({ role: 'assistant', content: assistantContent });

      const toolUseBlocks = assistantContent.filter(block => block?.type === 'tool_use');
      if (toolUseBlocks.length === 0) {
        finalText = extractAssistantText(assistantContent);
        break;
      }

      const toolResultBlocks = [];
      for (const toolUse of toolUseBlocks) {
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

        if (consecutiveIdenticalCount >= 3) {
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

        if (!enabledToolSet.has(toolName)) {
          toolResultBlocks.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            is_error: true,
            content: [{ type: 'text', text: `Error: Tool "${toolName}" is not enabled in this session.` }],
          });
          continue;
        }

        report(`[turn ${turns}] ${toolName}`);
        const mcpResult = await mcpClient.callTool(toolName, toolInput);
        if (!mcpResult?.isError) {
          const parsedPayload = parseToolResultPayload(mcpResult);
          if ((toolName === 'scene_create' || toolName === 'scene_create_asset') && typeof parsedPayload?.sessionId === 'string') {
            activeSessionId = parsedPayload.sessionId;
          }
          if (toolName === 'scene_dispose') {
            activeSessionId = null;
          }
          if (MUTATING_TOOL_NAMES.has(toolName)) {
            await mcpClient.exportAndWriteRecipe(options.outPath, { sessionId: activeSessionId });
            recipeUpdated = true;
          }
        }

        toolResultBlocks.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          is_error: Boolean(mcpResult?.isError),
          content: mapMcpContentToToolResultBlocks(mcpResult),
        });
      }

      messages.push({ role: 'user', content: toolResultBlocks });

      if (turn === options.maxTurns - 1) {
        throw new Error(`Stopped after reaching --max-turns (${options.maxTurns}). Pass a higher --max-turns up to ${MAX_ALLOWED_TURNS} to continue.`);
      }
    }

    let renderedPath = null;
    let exportedGlbPath = null;
    let exportedWebPath = null;
    const hasPostRunOutputs = Boolean(options.renderPath || options.exportGlbPath || options.exportWebPath);
    if (hasPostRunOutputs) {
      if (!activeSessionId && !recipeUpdated && !options.scene) {
        throw new Error('Cannot write --render, --export-glb, or --export-web because no scene was created or loaded in this session.');
      }
      if (options.renderPath) {
        if (typeof mcpClient.renderPreview !== 'function') {
          throw new Error('Configured MCP client does not support --render.');
        }
        const rendered = await mcpClient.renderPreview(options.renderPath, { sessionId: activeSessionId });
        renderedPath = rendered.outPath;
      }
      if (options.exportGlbPath) {
        if (typeof mcpClient.exportGlb !== 'function') {
          throw new Error('Configured MCP client does not support --export-glb.');
        }
        const exportedGlb = await mcpClient.exportGlb(options.exportGlbPath, { sessionId: activeSessionId });
        exportedGlbPath = exportedGlb.outPath;
      }
      if (options.exportWebPath) {
        if (typeof mcpClient.exportWeb !== 'function') {
          throw new Error('Configured MCP client does not support --export-web.');
        }
        const exportedWeb = await mcpClient.exportWeb(options.exportWebPath, { sessionId: activeSessionId });
        exportedWebPath = exportedWeb.outPath;
      }
    }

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
        }
      } catch {
        // Optional usage summary must never fail a completed run.
      }
    }

    return {
      ok: true,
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
      exportedGlbPath,
      exportedWebPath,
      sessionPath: options.sessionPath ?? null,
      creditsRemaining,
      usage: totalUsage,
      routeHistory,
    };
  } finally {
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
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  createMcpClient = createCrucibleMcpClient,
  mcpClientOptions = {},
  stdin = process.stdin,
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

  try {
    const result = await runAgentSession(options, {
      environment,
      storeOptions,
      fetchImplementation,
      createMcpClient,
      mcpClientOptions,
      progress: error,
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
    if (options.json) {
      log(JSON.stringify(result));
      return 0;
    }
    if (result.text) {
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
    }
    return 0;
  } catch (failure) {
    if (options.json) {
      log(JSON.stringify({ ok: false, error: failure.message }));
    } else {
      error(`crucible agent: ${failure.message}`);
    }
    return 1;
  }
}

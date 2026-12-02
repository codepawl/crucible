// Headless AI agent CLI (`crucible agent`) driving `crucible-mcp` through pluggable AI routing.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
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
  CORE_TOOL_NAMES,
  MUTATING_TOOL_NAMES,
  createCrucibleMcpClient,
  parseToolResultPayload,
} from './crucible-mcp-client.mjs';
import packageMetadata from '../package.json' with { type: 'json' };

export const DEFAULT_MODEL_ALIAS = DEFAULT_MANAGED_MODEL_ALIAS;
export const DEFAULT_MAX_TURNS = 30;
export const MAX_ALLOWED_TURNS = 60;
export const DEFAULT_MAX_TOKENS = 16000;
export const MODEL_ALIASES = MANAGED_MODEL_ALIASES;

export const AGENT_USAGE = `Usage: crucible agent "<prompt>" [--scene <in.json>] [--out <out.json>] [--provider <name>] [--model <name>] [--base-url <url>] [--api-format anthropic|openai] [--api-key-env <VAR>] [--fallback <provider[:model]>] [--attribution] [--dry-run] [--max-turns <1..60>] [--backend cpu|gpu] [--jobs <dir>] [--json] [--quiet]`;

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

/** Parse `crucible agent` CLI arguments and validate routing/runtime flags. */
export function parseAgentArguments(argumentList) {
  const options = {
    prompt: null,
    scene: null,
    out: null,
    model: DEFAULT_MODEL_ALIAS,
    modelExplicit: false,
    maxTurns: DEFAULT_MAX_TURNS,
    backend: 'gpu',
    jobs: null,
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
      if (value === undefined || value.startsWith('--')) {
        throw new TypeError(`${argument}: pass a value after ${argument}.`);
      }
      index += 1;
      if (argument === '--max-turns') {
        const parsedTurns = Number(value);
        if (!Number.isInteger(parsedTurns) || parsedTurns < 1 || parsedTurns > MAX_ALLOWED_TURNS) {
          throw new RangeError(`--max-turns must be a whole number from 1 to ${MAX_ALLOWED_TURNS}, got "${value}".`);
        }
        options.maxTurns = parsedTurns;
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
  if (!options.prompt || !options.prompt.trim()) {
    throw new TypeError('Pass a prompt string, such as: crucible agent "Create a studio-lit ceramic mug".');
  }
  options.modelId = resolveModelId(options.model);
  options.outPath = resolve(options.out ?? options.scene ?? 'scene.json');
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
  lines.push(`Enabled tools (${result.enabledTools.length}): ${result.enabledTools.join(', ')}`);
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
  now = Date.now,
  sleep,
} = {}) {
  const noPromo = isPromoSuppressed(environment);
  const mergedStoreOptions = { environment, ...storeOptions };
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
      prompt: options.prompt,
      scene: options.scene ?? null,
      outPath: options.outPath,
      enabledTools: [...CORE_TOOL_NAMES],
    };
  }

  const report = message => {
    if (!options.quiet && !options.json) {
      progress(message);
    }
  };

  const runId = randomUUID();
  const mcpClient = await createMcpClient({
    backend: options.backend,
    jobsDir: options.jobs ?? undefined,
    environment,
    ...mcpClientOptions,
  });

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
    let openingText = options.prompt;
    if (options.scene) {
      const opened = await mcpClient.openScene(options.scene);
      activeSessionId = opened.sessionId;
      openingText = `${opened.digest}\n\nUser request: ${options.prompt}`;
    }

    const messages = [{ role: 'user', content: openingText }];
    let finalText = '';

    for (let turn = 0; turn < options.maxTurns; turn += 1) {
      turns = turn + 1;
      const routedTurn = await callRoutedModel({
        routes: routePlan.routes,
        messages,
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

        if (!CORE_TOOL_NAMES.includes(toolName)) {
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
      turns,
      toolCalls,
      text: finalText,
      outPath: options.outPath,
      recipeUpdated,
      creditsRemaining,
      usage: totalUsage,
      routeHistory,
    };
  } finally {
    await mcpClient.close();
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

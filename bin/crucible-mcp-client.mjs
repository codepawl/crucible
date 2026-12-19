// Zero-dependency stdio JSON-RPC 2.0 MCP client for `crucible agent`.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_TOOL_PRESETS, MCP_TOOL_PRESET_NAMES } from './crucible-mcp-flags.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REQUEST_TIMEOUT_MS = 120 * 1000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5 * 1000;
const MAX_STDERR_BYTES = 8192;
const VALID_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

export const CORE_TOOL_NAMES = MCP_TOOL_PRESETS.core;

export const MUTATING_TOOL_NAMES = new Set([
  'scene_create',
  'scene_create_asset',
  'scene_apply',
  'scene_restore',
  'mesh_edit',
  'mesh_stack',
]);

async function writeContentsAtomically(filePath, content, encoding) {
  const resolvedPath = resolve(filePath);
  const directory = dirname(resolvedPath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = join(directory, `.${basename(resolvedPath)}.${process.pid}-${randomUUID()}.tmp`);
  try {
    if (encoding) {
      await writeFile(temporaryPath, content, encoding);
    } else {
      await writeFile(temporaryPath, content);
    }
    await rename(temporaryPath, resolvedPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  return resolvedPath;
}

export async function writeJsonAtomically(filePath, value) {
  return writeContentsAtomically(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export async function writeBytesAtomically(filePath, bytes) {
  return writeContentsAtomically(filePath, bytes);
}

/** Expand a `--tools` preset or comma-separated tool list for `crucible agent`. */
export function resolveAgentToolSelection(toolsSpecification = 'core') {
  const rawTokens = Array.isArray(toolsSpecification)
    ? toolsSpecification.map(entry => String(entry).trim())
    : String(toolsSpecification).split(',').map(entry => entry.trim());
  if (rawTokens.some(token => token.length === 0)) {
    throw new TypeError(`--tools must name a preset (${MCP_TOOL_PRESET_NAMES.join(', ')}) or comma-separated tool names; got "${toolsSpecification}".`);
  }
  const tokens = [...new Set(rawTokens)];
  if (tokens.includes('full')) {
    return {
      spec: 'full',
      allowAll: true,
      allowedNames: null,
    };
  }
  const expanded = [];
  const seen = new Set();
  for (const token of tokens) {
    if (Object.hasOwn(MCP_TOOL_PRESETS, token)) {
      for (const presetToolName of MCP_TOOL_PRESETS[token]) {
        if (!seen.has(presetToolName)) {
          seen.add(presetToolName);
          expanded.push(presetToolName);
        }
      }
      continue;
    }
    if (!VALID_TOOL_NAME_PATTERN.test(token)) {
      throw new TypeError(`--tools: invalid tool or preset "${token}". Use presets (${MCP_TOOL_PRESET_NAMES.join(', ')}) or snake_case MCP tool names.`);
    }
    if (!seen.has(token)) {
      seen.add(token);
      expanded.push(token);
    }
  }
  return {
    spec: tokens.join(','),
    allowAll: false,
    allowedNames: Object.freeze(expanded),
  };
}

export function parseToolResultPayload(result) {
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const contentBlocks = Array.isArray(result?.content) ? result.content : [];
  for (const block of contentBlocks) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      try {
        const parsed = JSON.parse(block.text);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      } catch {
        // Non-JSON text blocks are ignored here.
      }
    }
  }
  return null;
}

export function extractToolErrorText(result) {
  const contentBlocks = Array.isArray(result?.content) ? result.content : [];
  const textParts = contentBlocks
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim())
    .filter(Boolean);
  return textParts.join('\n') || 'MCP tool call failed.';
}

export function toAnthropicToolDefinitions(mcpTools, allowedToolNames = CORE_TOOL_NAMES) {
  const list = Array.isArray(mcpTools) ? mcpTools : [];
  const toDefinition = tool => ({
    name: tool.name,
    description: typeof tool.description === 'string' ? tool.description : '',
    input_schema: tool.inputSchema && typeof tool.inputSchema === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} },
  });
  if (allowedToolNames === null) {
    return list
      .filter(tool => tool && typeof tool.name === 'string' && tool.name.length > 0)
      .map(toDefinition);
  }
  const allowedSet = new Set(allowedToolNames);
  const byName = new Map();
  for (const tool of list) {
    if (tool && typeof tool.name === 'string' && allowedSet.has(tool.name)) {
      byName.set(tool.name, tool);
    }
  }
  const definitions = [];
  for (const name of allowedToolNames) {
    const tool = byName.get(name);
    if (!tool) {
      continue;
    }
    definitions.push(toDefinition(tool));
  }
  return definitions;
}

export function buildOpeningSceneDigest({ scenePath, createResult, recipe }) {
  const payload = parseToolResultPayload(createResult) ?? {};
  const inspection = payload.inspection ?? {};
  const counts = inspection.counts ?? {};
  const partsCount = counts.parts ?? (Array.isArray(recipe?.nodes) ? recipe.nodes.length : 0);
  const geometriesCount = counts.geometries ?? (Array.isArray(recipe?.geometries) ? recipe.geometries.length : 0);
  const materialsCount = counts.materials ?? (Array.isArray(recipe?.materials) ? recipe.materials.length : 0);
  const nodeList = Array.isArray(inspection.nodes)
    ? inspection.nodes
    : Array.isArray(recipe?.nodes)
      ? recipe.nodes
      : [];
  const nodeIds = nodeList
    .map(node => node?.id)
    .filter(id => typeof id === 'string');
  const shownIds = nodeIds.slice(0, 25);
  const overflowCount = nodeIds.length - shownIds.length;
  const lines = [
    `Opened scene from ${scenePath} (sessionId: ${payload.sessionId ?? 'active'}, revision: ${payload.revision ?? 0}).`,
    `Counts: ${partsCount} part(s), ${geometriesCount} geometry definition(s), ${materialsCount} material(s).`,
  ];
  if (shownIds.length > 0) {
    const suffix = overflowCount > 0 ? ` (+${overflowCount} more)` : '';
    lines.push(`Node IDs: ${shownIds.join(', ')}${suffix}.`);
  }
  return lines.join('\n');
}

export async function createCrucibleMcpClient({
  backend,
  jobsDir,
  tools: toolsOption = 'core',
  assetsDir,
  packsDir,
  audioDir,
  memoryMiB,
  gpuQueue,
  serverCommand = process.execPath,
  serverArgs,
  cwd = process.cwd(),
  environment = process.env,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  spawnImplementation = spawn,
} = {}) {
  const toolSelection = resolveAgentToolSelection(toolsOption);
  const defaultArgs = [
    join(packageRoot, 'bin', 'crucible-mcp.mjs'),
    ...(backend ? ['--backend', backend] : []),
    ...(jobsDir ? ['--jobs', resolve(jobsDir)] : []),
    ...(assetsDir ? ['--assets', resolve(assetsDir)] : []),
    ...(packsDir ? ['--packs', packsDir === 'none' ? 'none' : resolve(packsDir)] : []),
    ...(audioDir ? ['--audio', resolve(audioDir)] : []),
    ...(memoryMiB !== undefined && memoryMiB !== null ? ['--memory', String(memoryMiB)] : []),
    ...(gpuQueue ? ['--gpu-queue', gpuQueue] : []),
    // The model's first answer takes longer than Chrome's start, so the browser is ready when the first scene call arrives.
    '--warm-preview',
    'on',
    '--tools',
    toolSelection.allowAll ? 'full' : toolSelection.allowedNames.join(','),
  ];
  const child = spawnImplementation(serverCommand, serverArgs ?? defaultArgs, {
    cwd,
    env: environment,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let nextRequestId = 1;
  let stdoutBuffer = '';
  let stderrTail = '';
  let closed = false;
  const pendingRequests = new Map();

  let stdinBroken = false;
  const rejectAllPending = reason => {
    for (const entry of pendingRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    pendingRequests.clear();
  };

  const exitPromise = new Promise(resolveExit => {
    child.once('close', (code, signal) => {
      closed = true;
      const suffix = stderrTail.trim() ? `\n${stderrTail.trim()}` : '';
      rejectAllPending(new Error(`MCP server exited unexpectedly (code ${code ?? 'null'}, signal ${signal ?? 'none'}).${suffix}`));
      resolveExit({ code, signal });
    });
    child.once('error', error => {
      closed = true;
      rejectAllPending(error);
      resolveExit({ error });
    });
  });

  // Decode as a stream: a character split across two pipe reads must not turn into U+FFFD.
  child.stdout?.setEncoding?.('utf8');
  child.stderr?.setEncoding?.('utf8');
  // A server that stops reading mid-run makes the next write fail; report it on the waiting calls, not as a crash.
  // The process may still be alive, so this is not `closed`: close() must still end and stop it.
  child.stdin?.on?.('error', stdinError => {
    stdinBroken = true;
    rejectAllPending(new Error(`MCP server stopped reading requests (${stdinError.code ?? stdinError.message}).`));
  });

  child.stderr?.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES);
  });

  child.stdout?.on('data', chunk => {
    stdoutBuffer += chunk.toString('utf8');
    let newlineIndex = stdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, '').trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      newlineIndex = stdoutBuffer.indexOf('\n');
      if (!line) {
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && pendingRequests.has(message.id)) {
        const entry = pendingRequests.get(message.id);
        pendingRequests.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
          const errorMessage = message.error.message || JSON.stringify(message.error);
          const rpcError = new Error(`MCP error (${message.error.code ?? 'unknown'}): ${errorMessage}`);
          rpcError.code = message.error.code;
          entry.reject(rpcError);
        } else {
          entry.resolve(message.result);
        }
      }
    }
  });

  const sendMessage = payload => {
    if (closed || stdinBroken || !child.stdin || child.stdin.destroyed) {
      throw new Error('MCP server connection is closed.');
    }
    const line = JSON.stringify(payload);
    const flags = serverArgs ?? defaultArgs;
    const large = flags.some((flag, index) => flag === '--large-scenes' && flags[index + 1] === 'on');
    const limit = (large ? 16 : 2) * 1024 * 1024;
    const bytes = Buffer.byteLength(line);
    if (bytes > limit) {
      throw new RangeError(`MCP request has ${bytes} bytes, above the ${limit} byte stdio limit. Split the request${large ? '' : ' or start the local server with --large-scenes on'}.`);
    }
    child.stdin.write(`${line}\n`);
  };

  const request = (method, params) => {
    const id = nextRequestId;
    nextRequestId += 1;
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        rejectRequest(new Error(`MCP request "${method}" timed out after ${requestTimeoutMs} ms.`));
      }, requestTimeoutMs);
      timer.unref?.();
      pendingRequests.set(id, { resolve: resolveRequest, reject: rejectRequest, timer });
      try {
        sendMessage({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        rejectRequest(error);
      }
    });
  };

  const notify = (method, params) => {
    sendMessage({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  };

  const close = async () => {
    if (closed) {
      await exitPromise;
      return;
    }
    try {
      child.stdin?.end();
    } catch {
      // Ignore stdin close errors during teardown.
    }
    let timeoutHandle;
    const waitResult = await Promise.race([
      exitPromise.then(() => 'exited'),
      new Promise(resolveWait => {
        timeoutHandle = setTimeout(() => resolveWait('timeout'), shutdownTimeoutMs);
        timeoutHandle.unref?.();
      }),
    ]);
    clearTimeout(timeoutHandle);
    if (waitResult === 'timeout' && !closed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill failures if process already exited.
      }
      let forceTimeoutHandle;
      await Promise.race([
        exitPromise,
        new Promise(resolveForce => {
          forceTimeoutHandle = setTimeout(() => {
            if (!closed) {
              try {
                child.kill('SIGKILL');
              } catch {
                // Ignore kill failures.
              }
            }
            resolveForce();
          }, 1000);
          forceTimeoutHandle.unref?.();
        }),
      ]);
      clearTimeout(forceTimeoutHandle);
    }
  };

  let tools = [];
  let rawTools = [];

  try {
    await request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'crucible-cli-agent', version: '1.0.0' },
    });
    notify('notifications/initialized');
    const listResponse = await request('tools/list', {});
    const listedTools = Array.isArray(listResponse?.tools) ? listResponse.tools : [];
    if (toolSelection.allowAll) {
      rawTools = listedTools.filter(tool => tool && typeof tool.name === 'string' && tool.name.length > 0);
      tools = toAnthropicToolDefinitions(rawTools, null);
    } else {
      const allowedSet = new Set(toolSelection.allowedNames);
      rawTools = listedTools.filter(tool => tool && allowedSet.has(tool.name));
      tools = toAnthropicToolDefinitions(rawTools, toolSelection.allowedNames);
    }
  } catch (error) {
    await close();
    throw error;
  }

  const callTool = (name, toolArguments = {}) => request('tools/call', { name, arguments: toolArguments });

  const openScene = async scenePath => {
    const resolvedScenePath = resolve(scenePath);
    let rawSceneText;
    try {
      rawSceneText = await readFile(resolvedScenePath, 'utf8');
    } catch (error) {
      throw new Error(`Could not read --scene file ${resolvedScenePath}: ${error.message}`);
    }
    let recipe;
    try {
      recipe = JSON.parse(rawSceneText);
    } catch (error) {
      throw new Error(`--scene file ${resolvedScenePath} is not valid JSON: ${error.message}`);
    }
    const createResult = await callTool('scene_create', { recipe });
    if (createResult?.isError) {
      throw new Error(`Could not load --scene ${resolvedScenePath}: ${extractToolErrorText(createResult)}`);
    }
    const payload = parseToolResultPayload(createResult);
    return {
      createResult,
      sessionId: typeof payload?.sessionId === 'string' ? payload.sessionId : null,
      digest: buildOpeningSceneDigest({ scenePath, createResult, recipe }),
    };
  };

  const exportAndWriteRecipe = async (outPath, { sessionId } = {}) => {
    const exportArguments = sessionId ? { sessionId } : {};
    const exportResult = await callTool('scene_export_recipe', exportArguments);
    if (exportResult?.isError) {
      throw new Error(`Failed to export updated recipe: ${extractToolErrorText(exportResult)}`);
    }
    const payload = parseToolResultPayload(exportResult);
    const recipe = payload?.recipe ?? payload;
    if (!recipe || typeof recipe !== 'object') {
      throw new Error('scene_export_recipe did not return a valid recipe object.');
    }
    const writtenPath = await writeJsonAtomically(outPath, recipe);
    return { outPath: writtenPath, recipe, revision: payload?.revision ?? null };
  };

  const renderPreview = async (outPngPath, { sessionId } = {}) => {
    const lookArguments = sessionId ? { sessionId } : {};
    const lookResult = await callTool('scene_look', lookArguments);
    if (lookResult?.isError) {
      throw new Error(`Failed to render preview: ${extractToolErrorText(lookResult)}`);
    }
    const blocks = Array.isArray(lookResult?.content) ? lookResult.content : [];
    const imageBlock = blocks.find(block => block?.type === 'image' && typeof block.data === 'string' && block.data.length > 0);
    if (!imageBlock) {
      throw new Error('scene_look did not return an image to write for --render.');
    }
    const bytes = Buffer.from(imageBlock.data, 'base64');
    const writtenPath = await writeBytesAtomically(outPngPath, bytes);
    return { outPath: writtenPath, bytes: bytes.length };
  };

  const exportGlb = async (outGlbPath, { sessionId } = {}) => {
    const glbArguments = sessionId ? { sessionId } : {};
    const glbResult = await callTool('scene_export_glb', glbArguments);
    if (glbResult?.isError) {
      throw new Error(`Failed to export GLB: ${extractToolErrorText(glbResult)}`);
    }
    const payload = parseToolResultPayload(glbResult);
    if (typeof payload?.path !== 'string' || !payload.path) {
      throw new Error('scene_export_glb did not return an exported file path.');
    }
    const bytes = await readFile(payload.path);
    const writtenPath = await writeBytesAtomically(outGlbPath, bytes);
    return { outPath: writtenPath, bytes: bytes.length, sha256: payload.sha256 ?? null };
  };

  const exportWeb = async (outWebDirectory, { sessionId } = {}) => {
    const webArguments = sessionId ? { sessionId } : {};
    const webResult = await callTool('scene_export_web', webArguments);
    if (webResult?.isError) {
      throw new Error(`Failed to export web build: ${extractToolErrorText(webResult)}`);
    }
    const payload = parseToolResultPayload(webResult);
    const sourceDirectory = typeof payload?.directory === 'string' && payload.directory
      ? payload.directory
      : (typeof payload?.entry === 'string' && payload.entry ? dirname(payload.entry) : null);
    if (!sourceDirectory) {
      throw new Error('scene_export_web did not return an exported directory path.');
    }
    const targetDirectory = resolve(outWebDirectory);
    await mkdir(targetDirectory, { recursive: true });
    await cp(sourceDirectory, targetDirectory, { recursive: true, force: true });
    return { outPath: targetDirectory, entry: join(targetDirectory, 'index.html') };
  };

  return {
    tools,
    rawTools,
    callTool,
    openScene,
    exportAndWriteRecipe,
    renderPreview,
    exportGlb,
    exportWeb,
    close,
  };
}

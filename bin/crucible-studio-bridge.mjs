// Host bridge connecting Studio's `globalThis.crucibleShell.agentChat` slot to `crucible agent --events`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createAgentScene } from '../src/agent-scene.js';
import { branchesFilePathFor, readBranchesFile } from '../src/agent-branches-file.js';
import { parseAgentChatEvent } from '../src/studio-agent-chat.js';

const DEFAULT_EFFORTS = new Set(['low', 'medium', 'high']);
const MAX_BRIDGE_MODELS = 16;
const MAX_ERROR_MESSAGE_LENGTH = 300;

function defaultCliEntryPath() {
  try {
    const moduleUrl = import.meta.url;
    if (typeof moduleUrl === 'string' && moduleUrl.startsWith('file:')) {
      return fileURLToPath(new URL('./crucible.mjs', moduleUrl));
    }
  } catch {
    // Bundled runtimes may pass `cliCommand` and `cliArgs` explicitly.
  }
  return null;
}

function normalizeModelCatalog(rawModels) {
  if (!Array.isArray(rawModels)) {
    return [];
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of rawModels) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') {
      continue;
    }
    const id = entry.id.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const item = { id };
    if (typeof entry.label === 'string' && entry.label.trim()) {
      item.label = entry.label.trim();
    }
    if (typeof entry.provider === 'string' && entry.provider.trim()) {
      item.provider = entry.provider.trim();
    }
    if (typeof entry.free === 'boolean') {
      item.free = entry.free;
    }
    normalized.push(item);
    if (normalized.length >= MAX_BRIDGE_MODELS) {
      break;
    }
  }
  return normalized;
}

function clampNoticeMessage(text, fallbackMessage) {
  const source = typeof text === 'string' ? text.trim() : '';
  const nonEmpty = source || fallbackMessage;
  return nonEmpty.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

/**
 * Creates a Studio `globalThis.crucibleShell.agentChat` host backed by `crucible agent --events`.
 * Streams NDJSON events into subscribed Studio listeners and notifies `onSceneUpdated` before delivering `step`/`done`.
 */
export function createStudioAgentBridge({
  scenePath = null,
  outPath = scenePath,
  provider = null,
  model = null,
  modelId = model,
  models = [],
  effort = null,
  tools = 'core',
  sessionPath = null,
  extraArgs = [],
  environment = process.env,
  cliCommand = process.execPath,
  cliArgs = null,
  spawnProcess = spawn,
  onSceneUpdated = null,
} = {}) {
  if (typeof outPath !== 'string' || !outPath.trim()) {
    throw new TypeError('createStudioAgentBridge: outPath (or scenePath) must be a non-empty file path.');
  }
  if (effort !== null && effort !== undefined && !DEFAULT_EFFORTS.has(effort)) {
    throw new RangeError(`createStudioAgentBridge: effort must be low, medium, or high, got "${effort}".`);
  }

  const resolvedCliArgs = Array.isArray(cliArgs)
    ? [...cliArgs]
    : (() => {
        const entry = defaultCliEntryPath();
        return entry ? [entry] : null;
      })();
  if (!resolvedCliArgs) {
    throw new TypeError('createStudioAgentBridge: pass cliArgs when running outside a file:// module.');
  }

  const normalizedModels = normalizeModelCatalog(models);
  let activeProvider = typeof provider === 'string' && provider.trim() ? provider.trim() : null;
  let activeModelId = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : null;
  let activeModel = typeof model === 'string' && model.trim() ? model.trim() : activeModelId;
  const activeEffort = typeof effort === 'string' ? effort : null;

  const listeners = new Set();
  let activeRun = null;
  let startingRun = false;
  let lastPrompt = null;
  let lastSeenSceneText = null;
  let lastSeenBranchesText = null;

  function buildStatusSnapshot() {
    const status = { type: 'status', mode: tools || 'core' };
    if (activeModel) {
      status.model = activeModel;
    }
    if (activeModelId) {
      status.modelId = activeModelId;
    }
    if (activeProvider) {
      status.provider = activeProvider;
    }
    if (activeEffort) {
      status.effort = activeEffort;
    }
    if (normalizedModels.length > 0) {
      status.models = normalizedModels;
    }
    return parseAgentChatEvent(status);
  }

  function emitEvent(rawEvent) {
    let parsed;
    try {
      parsed = parseAgentChatEvent(rawEvent);
    } catch {
      return;
    }
    if (!parsed) {
      return;
    }
    for (const listener of [...listeners]) {
      try {
        listener(parsed);
      } catch {
        // One misbehaving listener must not interrupt the host stream.
      }
    }
  }

  async function readBranchesBesideScene() {
    return readBranchesFile(branchesFilePathFor(outPath), { validateRecipe: recipe => createAgentScene(recipe).dispose?.() });
  }

  async function notifySceneUpdateIfChanged(nodeId) {
    if (typeof onSceneUpdated !== 'function' || !existsSync(outPath)) {
      return;
    }
    try {
      const text = await readFile(outPath, 'utf8');
      const branchesResult = await readBranchesBesideScene();
      const branchesText = JSON.stringify(branchesResult);
      const sceneChanged = text !== lastSeenSceneText;
      if (!sceneChanged && branchesText === lastSeenBranchesText) {
        return;
      }
      const recipe = JSON.parse(text);
      lastSeenSceneText = text;
      lastSeenBranchesText = branchesText;
      await onSceneUpdated({ outPath, text, recipe, nodeId: nodeId ?? null, branches: branchesResult.branches, branchesNotice: branchesResult.notice });
    } catch {
      // Ignore transient partial/unreadable states; the atomic writer replaces files cleanly.
    }
  }

  function buildAgentCliArguments() {
    // The prompt travels on stdin: as an argument it would show in the process list, and one that starts with "--"
    // would be read as an option.
    const cliArguments = [...resolvedCliArgs, 'agent', '--prompt-file', '-', '--events', '--out', outPath];
    if (typeof scenePath === 'string' && scenePath.trim() && existsSync(scenePath)) {
      cliArguments.push('--scene', scenePath);
    }
    if (activeProvider) {
      cliArguments.push('--provider', activeProvider);
    }
    const modelArgument = activeModelId ?? activeModel;
    if (modelArgument) {
      cliArguments.push('--model', modelArgument);
    }
    if (activeEffort) {
      cliArguments.push('--effort', activeEffort);
    }
    if (typeof tools === 'string' && tools.trim()) {
      cliArguments.push('--tools', tools.trim());
    }
    if (typeof sessionPath === 'string' && sessionPath.trim()) {
      cliArguments.push('--session', sessionPath.trim());
    }
    if (Array.isArray(extraArgs)) {
      for (const extraArgument of extraArgs) {
        cliArguments.push(String(extraArgument));
      }
    }
    return cliArguments;
  }

  async function send(text) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new TypeError('agentChat.send: prompt must be a non-empty string.');
    }
    if (startingRun || activeRun) {
      throw new Error('An agent run is already active. Wait for it to finish or call stop().');
    }
    const trimmedPrompt = text.trim();
    lastPrompt = trimmedPrompt;
    startingRun = true;

    try {
      if (existsSync(outPath)) {
        try {
          lastSeenSceneText = await readFile(outPath, 'utf8');
        } catch {
          lastSeenSceneText = null;
        }
      } else {
        lastSeenSceneText = null;
      }

      const commandArguments = buildAgentCliArguments();
      const childProcess = spawnProcess(cliCommand, commandArguments, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: environment,
        windowsHide: true,
      });
      if (!childProcess.stdin) {
        childProcess.kill?.();
        throw new TypeError('createStudioAgentBridge: spawnProcess must return a child with a writable stdin, because the prompt is sent there.');
      }
      childProcess.stdin.on('error', () => {
        // A child that exits before it reads the prompt reports that through its exit code.
      });
      childProcess.stdin.end(trimmedPrompt);

      const runState = {
        childProcess,
        stopRequested: false,
        terminalEmitted: false,
        lineBuffer: '',
        stderrText: '',
        pendingQueue: Promise.resolve(),
      };
      activeRun = runState;
      startingRun = false;

    const handleParsedLine = lineText => {
      const trimmedLine = lineText.trim();
      if (!trimmedLine) {
        return;
      }
      let eventPayload;
      try {
        eventPayload = JSON.parse(trimmedLine);
      } catch {
        return;
      }
      if (!eventPayload || typeof eventPayload !== 'object' || Array.isArray(eventPayload)) {
        return;
      }
      if (eventPayload.type === 'step' || eventPayload.type === 'done') {
        runState.pendingQueue = runState.pendingQueue.then(async () => {
          await notifySceneUpdateIfChanged(eventPayload.nodeId ?? null);
          if (eventPayload.type === 'done') {
            if (runState.terminalEmitted) {
              return;
            }
            runState.terminalEmitted = true;
          }
          emitEvent(eventPayload);
        });
        return;
      }
      runState.pendingQueue = runState.pendingQueue.then(() => {
        if (eventPayload.type === 'stopped' || eventPayload.type === 'error') {
          if (runState.terminalEmitted) {
            return;
          }
          runState.terminalEmitted = true;
        }
        emitEvent(eventPayload);
      });
    };

    childProcess.stdout?.setEncoding('utf8');
    childProcess.stdout?.on('data', chunk => {
      runState.lineBuffer += chunk;
      let newlineIndex = runState.lineBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = runState.lineBuffer.slice(0, newlineIndex);
        runState.lineBuffer = runState.lineBuffer.slice(newlineIndex + 1);
        handleParsedLine(line);
        newlineIndex = runState.lineBuffer.indexOf('\n');
      }
    });

    childProcess.stderr?.setEncoding('utf8');
    childProcess.stderr?.on('data', chunk => {
      runState.stderrText = (runState.stderrText + chunk).slice(-4000);
    });

      return new Promise((resolveRun, rejectRun) => {
        childProcess.once('error', spawnError => {
          runState.pendingQueue = runState.pendingQueue.then(() => {
            activeRun = null;
            if (!runState.terminalEmitted) {
              runState.terminalEmitted = true;
              emitEvent({
                type: 'error',
                message: clampNoticeMessage(spawnError?.message, 'Failed to launch agent process.'),
              });
            }
            rejectRun(spawnError);
          });
        });

        childProcess.once('close', exitCode => {
          if (runState.lineBuffer.trim()) {
            handleParsedLine(runState.lineBuffer);
            runState.lineBuffer = '';
          }
          runState.pendingQueue = runState.pendingQueue.then(async () => {
            await notifySceneUpdateIfChanged(null);
            activeRun = null;
            if (!runState.terminalEmitted) {
              runState.terminalEmitted = true;
              if (runState.stopRequested) {
                emitEvent({ type: 'stopped' });
              } else if (exitCode === 0) {
                emitEvent({ type: 'done' });
              } else {
                emitEvent({
                  type: 'error',
                  message: clampNoticeMessage(
                    runState.stderrText,
                    `Agent process exited with code ${exitCode}.`,
                  ),
                });
              }
            }
            resolveRun();
          });
        });
      });
    } catch (startError) {
      startingRun = false;
      throw startError;
    }
  }

  function stop() {
    if (!activeRun) {
      return;
    }
    activeRun.stopRequested = true;
    try {
      const sentSignal = activeRun.childProcess.kill('SIGINT');
      if (!sentSignal) {
        activeRun.childProcess.kill();
      }
    } catch {
      // Ignore ESRCH if the process already exited.
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('agentChat.subscribe: listener must be a function.');
    }
    listeners.add(listener);
    const snapshot = buildStatusSnapshot();
    if (snapshot) {
      listener(snapshot);
    }
    return () => {
      listeners.delete(listener);
    };
  }

  function selectModel(nextModelId) {
    if (startingRun || activeRun) {
      throw new Error('Cannot switch models while an agent run is in progress.');
    }
    if (typeof nextModelId !== 'string' || !nextModelId.trim()) {
      throw new TypeError('agentChat.selectModel: modelId must be a non-empty string.');
    }
    const trimmed = nextModelId.trim();
    const matched = normalizedModels.find(entry => entry.id === trimmed);
    activeModelId = trimmed;
    activeModel = matched?.label ?? trimmed;
    if (matched?.provider) {
      activeProvider = matched.provider;
    }
    emitEvent(buildStatusSnapshot());
  }

  function retry() {
    if (!lastPrompt) {
      return Promise.reject(new Error('No previous prompt to retry.'));
    }
    return send(lastPrompt);
  }

  return {
    send,
    stop,
    subscribe,
    selectModel,
    retry,
  };
}

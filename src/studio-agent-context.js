// Points the host's agent at what the person has selected. A host (the desktop app, for one) hands over
// `globalThis.crucibleShell.agentContext` with any of these functions, each optional:
//   selectionChanged(items)  called whenever the selection changes, so the host's chat can show it
//   addToChat(items)         the person chose Add to chat on the object menu
//   ask({ prompt, items })   the person typed a request in the box that Ask the agent opens at the pointer
// An item is { kind: 'node' | 'camera' | 'sun' | 'light', id, label }. Without a host nothing here shows.
// A face pick from the Face rule tab is { kind: 'faces', id (the part), label (a sentence), rule (a `select` rule, plain JSON),
// exact, robust }. Studio's own agent chat sends it as a text block after the person's words (studio-agent-attachments.js); a host
// that shows its own chat gets the same item through addToChat.
export const AGENT_CONTEXT_LIMITS = Object.freeze({ itemCount: 50, labelLength: 120, promptLength: 4000 });
const HOST_FUNCTIONS = Object.freeze(['selectionChanged', 'addToChat', 'ask']);
const ASK_BOX_MARGIN = 8;
let fallbackAgentHost = null;
let fallbackSelectionSync = null;

/** Register an in-app chat-backed context host used when no desktop shell `crucibleShell.agentContext` is provided. */
export function registerFallbackAgentHost(host) {
  fallbackAgentHost = host ?? null;
}

/** Clear the fallback context host when its panel unmounts or disposes. */
export function unregisterFallbackAgentHost(host) {
  if (fallbackAgentHost === host) {
    fallbackAgentHost = null;
    fallbackSelectionSync = null;
  }
}

/** Re-sync viewport selection into the chat-backed context host when auto-attach is re-enabled. */
export function syncFallbackAgentSelection() {
  fallbackSelectionSync?.();
}

/** Return the active desktop context host or the in-app chat fallback when available. */
export function resolveAgentContextHost() {
  return globalThis.crucibleShell?.agentContext ?? fallbackAgentHost;
}

/** Return the active `ask({ prompt, items })` function from desktop shell or chat fallback, or null. */
export function resolveAgentAsk() {
  const host = resolveAgentContextHost();
  return typeof host?.ask === 'function' ? host.ask : null;
}

/** The problems with a host object, as sentences; empty when it can be used. */
export function agentContextHostProblems(host) {
  if (host === null || typeof host !== 'object') {
    return [`crucibleShell.agentContext must be an object with any of ${HOST_FUNCTIONS.join(', ')}; got ${host === null ? 'null' : typeof host}.`];
  }
  const wrong = HOST_FUNCTIONS.filter(name => host[name] !== undefined && typeof host[name] !== 'function');
  const problems = wrong.map(name => `crucibleShell.agentContext.${name} must be a function.`);
  if (!HOST_FUNCTIONS.some(name => typeof host[name] === 'function')) {
    problems.push(`crucibleShell.agentContext needs at least one of ${HOST_FUNCTIONS.join(', ')}.`);
  }
  return problems;
}

function boundedLabel(label, fallback) {
  const text = typeof label === 'string' && label.trim() !== '' ? label.trim() : fallback;
  return text.slice(0, AGENT_CONTEXT_LIMITS.labelLength);
}

function sceneObjectKind(key) {
  if (key === 'camera' || key === 'sun') return key;
  return 'light';
}

/** The selected nodes, or the selected camera, sun or light, as items a host can show and pass to its agent. */
export function selectedAgentItems(controller) {
  const objectKey = controller.selectedObjectKey;
  if (objectKey) {
    const sceneObject = controller.listSceneObjects().find(candidate => candidate.key === objectKey);
    return [{ kind: sceneObjectKind(objectKey), id: objectKey, label: boundedLabel(sceneObject?.label, objectKey) }];
  }
  const nodesById = new Map(controller.exportRecipe().nodes.map(node => [node.id, node]));
  return controller.selectedNodeIds
    .slice(0, AGENT_CONTEXT_LIMITS.itemCount)
    .map(nodeId => ({ kind: 'node', id: nodeId, label: boundedLabel(nodesById.get(nodeId)?.label, nodeId) }));
}

export function itemsSummary(items) {
  if (items.length === 1) return items[0].label;
  return `${items[0].label} and ${items.length - 1} more`;
}

/** The small box that takes a request for the agent at the pointer. `onClose` runs whenever it closes, sent or not. */
export function createAskBox({ documentReference, createElement, createIcon, createIconButton, root, onSubmit, onClose = () => {}, placeholder = 'What should the agent do with it?', headIcon = 'agent' }) {
  const chip = createElement(documentReference, 'span', { className: 'crucible-studio-ask-target' });
  const input = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-ask-input',
    placeholder,
    attributes: { 'aria-label': 'Ask the agent', maxlength: String(AGENT_CONTEXT_LIMITS.promptLength) },
  });
  const sendButton = createIconButton(documentReference, 'send', 'Send to the agent', { type: 'submit', className: 'crucible-studio-ask-send' });
  const form = createElement(documentReference, 'form', { className: 'crucible-studio-ask', attributes: { role: 'dialog', 'aria-label': 'Ask the agent' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-ask-head' }, createIcon(documentReference, headIcon), chip),
    createElement(documentReference, 'div', { className: 'crucible-studio-ask-row' }, input, sendButton));
  form.hidden = true;
  let items = [];

  const syncSend = () => { sendButton.disabled = input.value.trim() === ''; };
  const close = () => {
    if (form.hidden) return;
    form.hidden = true;
    documentReference.removeEventListener('pointerdown', closeOnOutsidePointer, true);
    onClose();
  };
  function closeOnOutsidePointer(event) {
    if (!form.contains(event.target)) close();
  }
  input.addEventListener('input', syncSend);
  form.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const prompt = input.value.trim();
    if (prompt === '') return;
    onSubmit({ prompt, items });
    close();
  });
  root.append(form);

  function open(nextItems, clientX, clientY) {
    items = nextItems;
    chip.textContent = itemsSummary(items);
    input.value = '';
    syncSend();
    form.hidden = false;
    const view = documentReference.defaultView;
    const width = form.offsetWidth || 280;
    const height = form.offsetHeight || 80;
    const left = Math.max(ASK_BOX_MARGIN, Math.min(clientX, (view?.innerWidth ?? width) - width - ASK_BOX_MARGIN));
    const top = Math.max(ASK_BOX_MARGIN, Math.min(clientY, (view?.innerHeight ?? height) - height - ASK_BOX_MARGIN));
    form.style.left = `${left}px`;
    form.style.top = `${top}px`;
    documentReference.addEventListener('pointerdown', closeOnOutsidePointer, true);
    input.focus();
  }

  return { element: form, open, close, isOpen: () => !form.hidden };
}

/**
 * Wires the host's agent to the selection. `menuEntries(readMenuPoint)` returns the object menu rows the host supports;
 * `syncSelection()` tells the host when the selection changed. A host with problems is ignored and its problems reported.
 */
export function createAgentContext({ host, controller, documentReference, createElement, createIcon, createIconButton, root, announceError = () => {}, shouldAttachSelection = () => true }) {
  const problems = host === undefined ? [] : agentContextHostProblems(host);
  const usableHost = host !== undefined && problems.length === 0 ? host : null;
  if (problems.length > 0) announceError(problems.join(' '));
  let lastSelectionKey = null;
  const askBox = usableHost && typeof usableHost.ask === 'function'
    ? createAskBox({ documentReference, createElement, createIcon, createIconButton, root, onSubmit: request => usableHost.ask(request) })
    : null;

  function syncSelection() {
    if (typeof usableHost?.selectionChanged !== 'function') return;
    if (!shouldAttachSelection()) {
      if (lastSelectionKey !== null && lastSelectionKey !== '[]') {
        lastSelectionKey = '[]';
        usableHost.selectionChanged([]);
      }
      return;
    }
    const items = selectedAgentItems(controller);
    const selectionKey = JSON.stringify(items);
    if (selectionKey === lastSelectionKey) return;
    lastSelectionKey = selectionKey;
    usableHost.selectionChanged(items);
  }

  if (usableHost && usableHost === fallbackAgentHost) {
    fallbackSelectionSync = () => {
      lastSelectionKey = null;
      syncSelection();
    };
  }

  // With both choices the menu shows one Agent row whose submenu holds them; `makeSubmenu(label, icon, entries)` builds that row.
  function askWithPreset(buildPrompt) {
    const items = selectedAgentItems(controller);
    if (items.length === 0) return;
    usableHost.ask({ prompt: buildPrompt(itemsSummary(items)), items });
  }

  function menuEntries(readMenuPoint, makeSubmenu) {
    if (!usableHost) return [];
    const entries = [];
    const grouped = Boolean(askBox) && typeof usableHost.addToChat === 'function' && typeof makeSubmenu === 'function';
    if (askBox) {
      entries.push({ order: 5, label: grouped ? 'Ask…' : 'Ask the agent…', icon: 'agent', onChoose: () => {
        const items = selectedAgentItems(controller);
        if (items.length === 0) return;
        const [clientX, clientY] = readMenuPoint() ?? [0, 0];
        askBox.open(items, clientX, clientY);
      } });
    }
    if (typeof usableHost.addToChat === 'function') {
      entries.push({ order: 6, label: 'Add to chat', icon: 'chat', onChoose: () => {
        const items = selectedAgentItems(controller);
        if (items.length > 0) usableHost.addToChat(items);
      } });
    }
    const result = grouped ? [{ order: 5, element: makeSubmenu('Agent', 'agent', entries) }] : entries;
    if (typeof usableHost.ask === 'function' && typeof makeSubmenu === 'function') {
      const quickEntries = [
        { label: 'Edit material with AI', icon: 'material', onChoose: () => askWithPreset(target => `Improve the material and surface finish of ${target}.`) },
        { label: 'Refine shape & detail', icon: 'modifiers', onChoose: () => askWithPreset(target => `Refine the geometry, proportions, and detail of ${target}.`) },
        { label: 'Auto-unwrap UVs', icon: 'grid', onChoose: () => askWithPreset(target => `Unwrap and pack clean UVs with uniform texel density for ${target}.`) },
        { label: 'Rig & auto-weights', icon: 'handle', onChoose: () => askWithPreset(target => `Generate a clean skeleton rig and smooth weights for ${target}.`) },
        { label: 'Animate with AI', icon: 'play', onChoose: () => askWithPreset(target => `Create a smooth motion cycle or natural animation for ${target}.`) },
      ];
      result.push({ order: 7, element: makeSubmenu('AI Quick Actions', 'agent', quickEntries) });
    }
    return result;
  }

  return {
    host: usableHost,
    menuEntries,
    syncSelection,
    askBox,
    canAsk: Boolean(askBox),
    submitAsk: askBox ? request => usableHost.ask(request) : null,
    problems,
  };
}

export const AGENT_CONTEXT_CSS = `
.crucible-studio-ask {
  position: fixed;
  z-index: 40;
  display: grid;
  gap: 6px;
  inline-size: 300px;
  padding: 8px;
  border-radius: 14px;
  background: var(--studio-panel);
  color: var(--studio-text);
  box-shadow: 0 8px 28px rgb(0 0 0 / 0.18), 0 0 0 1px color-mix(in srgb, var(--studio-text) 10%, transparent);
}
.crucible-studio-ask[hidden] { display: none; }
.crucible-studio-ask-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-inline-size: 0;
  padding-inline: 4px;
  color: var(--studio-muted);
  font-size: 12px;
}
.crucible-studio-ask-head .crucible-studio-icon { flex: none; inline-size: 14px; block-size: 14px; color: var(--studio-accent); }
.crucible-studio-ask-target { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.crucible-studio-ask-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
}
.crucible-studio-ask .crucible-studio-ask-input[type="text"] {
  flex: 1;
  min-inline-size: 0;
  block-size: 28px;
  padding: 4px 8px;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
}
.crucible-studio-ask .crucible-studio-ask-send {
  flex: none;
  inline-size: 28px;
  block-size: 28px;
  border-radius: 999px;
  background: var(--studio-text);
  color: var(--studio-panel);
}
.crucible-studio-ask .crucible-studio-ask-send:disabled { opacity: 0.3; }
`;

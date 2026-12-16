// The Face rule tab: with faces picked in Edit mode, "Describe for the agent" turns the pick into a selection rule that finds the
// same faces again after the mesh is rebuilt, shows it as a sentence with whether it holds up, and attaches it to the next message
// to the agent. Nothing here changes the recipe or the history. Outside Edit mode the tab is one dashed line that says how to start.
import { AGENT_CONTEXT_LIMITS, itemsSummary, selectedAgentItems } from './studio-agent-context.js';
import { selectionMessageBlock, setAgentAttachment, subscribeAgentAttachment } from './studio-agent-attachments.js';
import { hasStudioTab, registerStudioStyle, registerStudioTab } from './studio-registry.js';

const TAB_ID = 'face-rule';
const NOT_EDITING = 'Press Tab to edit the mesh, then 3 for face mode, and pick the faces to describe.';
const NOT_FACE_MODE = 'Press 3 for face mode, then pick the faces to describe.';
const NOTHING_PICKED = 'Pick one or more faces to describe.';
const DESCRIBING = 'Finding a rule for the picked faces.';
const CHIP_NOTE = 'With next message';

registerStudioStyle(`
.crucible-studio .crucible-studio-facerule-body { padding: var(--studio-space-12); }
.crucible-studio-facerule {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-12);
}
.crucible-studio-facerule [hidden] { display: none; }
.crucible-studio-facerule-group { display: grid; gap: var(--studio-space-8); }
.crucible-studio-facerule-actions { display: flex; flex-wrap: wrap; gap: var(--studio-space-8); }
.crucible-studio-facerule-count { margin: 0; color: var(--studio-muted); }
.crucible-studio-facerule-sentence,
.crucible-studio-facerule-selection-summary { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.crucible-studio-facerule-status {
  display: flex;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  margin: 0;
  color: var(--studio-text);
  font-size: 12px;
}
.crucible-studio-facerule-status span { min-inline-size: 0; overflow-wrap: anywhere; line-height: 1.35; }
.crucible-studio-facerule-status .crucible-studio-icon { flex: none; inline-size: 14px; block-size: 14px; }
.crucible-studio-facerule-status[data-outcome="pass"] .crucible-studio-icon { color: var(--studio-ok); }
.crucible-studio-facerule-status[data-outcome="warning"] .crucible-studio-icon { color: var(--studio-warning); }
.crucible-studio .crucible-studio-facerule-button {
  padding-inline: 12px;
  border: 1px solid var(--studio-border);
  background: transparent;
  color: var(--studio-text);
  font-weight: 500;
}
.crucible-studio .crucible-studio-facerule-button[data-primary='true'] {
  border-color: transparent;
  background: var(--studio-text);
  color: var(--studio-panel);
  font-weight: 600;
}
@media (hover: hover) {
  .crucible-studio button.crucible-studio-facerule-button:hover { background: color-mix(in srgb, var(--studio-text) 7%, transparent); }
  .crucible-studio button.crucible-studio-facerule-button[data-primary='true']:hover { background: var(--studio-text); opacity: 0.88; }
}
.crucible-studio-facerule-rule summary { cursor: pointer; color: var(--studio-muted); font-size: 12px; }
.crucible-studio-facerule-rule pre {
  margin: var(--studio-space-8) 0 0;
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  font-size: 12px;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.crucible-studio-facerule-chip {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
}
.crucible-studio-facerule-chip > .crucible-studio-icon { inline-size: 16px; block-size: 16px; color: var(--studio-accent); }
.crucible-studio-facerule-chip-text { display: grid; min-inline-size: 0; }
.crucible-studio-facerule-chip-label { min-inline-size: 0; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow-wrap: anywhere; }
.crucible-studio-facerule-chip-note { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--studio-muted); font-size: 11px; }
.crucible-studio-facerule-empty {
  margin: 0;
  padding: var(--studio-space-12);
  border: 1px dashed color-mix(in srgb, var(--studio-text) 30%, transparent);
  border-radius: var(--studio-radius-control);
  color: var(--studio-muted);
}
`);

function percent(fraction) {
  return `${Math.round(fraction * 100)}%`;
}

/** The one-line status under the sentence, with the outcome that picks its icon. */
export function describeStatus(result) {
  if (!result.exact) {
    return { outcome: 'warning', text: `Not exact: finds ${percent(result.recall)} of the picked faces, ${percent(result.precision)} of it is picked.` };
  }
  if (result.robust) return { outcome: 'pass', text: 'Exact, and holds when the mesh is rebuilt' };
  return { outcome: 'warning', text: 'Exact on this mesh; may drift after a rebuild' };
}

/** The context item for the agent: the sentence for the person, the rule for a `select` field, and how far to trust it. */
export function faceRuleItem(nodeId, result) {
  return {
    kind: 'faces',
    id: nodeId,
    label: result.sentence.slice(0, AGENT_CONTEXT_LIMITS.labelLength * 2),
    rule: result.rule,
    exact: result.exact,
    robust: result.robust === true,
  };
}

export function createFaceRulePanel({ documentReference, controller, announce, builders, getMeshEditor }) {
  const { createElement, createIcon, createIconButton } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-facerule' });
  const emptySlot = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-empty' });
  const button = (className, text) => createElement(documentReference, 'button', { type: 'button', className: `crucible-studio-facerule-button ${className}`, textContent: text });
  const describeButton = button('crucible-studio-facerule-describe', 'Describe for the agent');
  const attachButton = button('crucible-studio-facerule-attach', 'Attach');
  attachButton.setAttribute('aria-label', 'Attach to next message');
  const copyButton = button('crucible-studio-facerule-copy', 'Copy rule');
  const selectionSummaryLineText = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-selection-summary' });
  const copySelectionButton = button('crucible-studio-facerule-copy-selection', 'Copy selection');
  const selectionGroup = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-group' },
    selectionSummaryLineText,
    createElement(documentReference, 'div', { className: 'crucible-studio-facerule-actions' }, copySelectionButton));
  const countLine = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-count' });
  const sentence = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-sentence', attributes: { 'aria-live': 'polite' } });
  const statusIcon = createIcon(documentReference, 'check');
  const statusText = createElement(documentReference, 'span');
  const status = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-status' }, statusIcon, statusText);
  const ruleText = createElement(documentReference, 'pre');
  const ruleDisclosure = createElement(documentReference, 'details', { className: 'crucible-studio-facerule-rule' }, createElement(documentReference, 'summary', { textContent: 'Show rule' }), ruleText);
  const chipLabel = createElement(documentReference, 'span', { className: 'crucible-studio-facerule-chip-label' });
  const chipNote = createElement(documentReference, 'span', { className: 'crucible-studio-facerule-chip-note', textContent: CHIP_NOTE });
  const chipText = createElement(documentReference, 'span', { className: 'crucible-studio-facerule-chip-text' }, chipLabel, chipNote);
  const removeButton = createIconButton(documentReference, 'close', 'Remove the face rule from the next message', { className: 'crucible-studio-facerule-remove' });
  const chip = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-chip' }, createIcon(documentReference, 'agent'), chipText, removeButton);
  const resultGroup = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-group' },
    sentence, status, ruleDisclosure,
    createElement(documentReference, 'div', { className: 'crucible-studio-facerule-actions' }, attachButton, copyButton));
  const pickGroup = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-group' }, countLine, describeButton);
  element.append(emptySlot, selectionGroup, pickGroup, resultGroup, chip);

  let shown = null;
  let attached = null;
  let usedChatPath = false;
  let pending = 0;

  const host = () => globalThis.crucibleShell?.agentContext;
  const hasChat = () => Boolean(globalThis.crucibleShell?.agentChat);
  const canAttach = () => hasChat() || typeof host()?.addToChat === 'function';

  function pickedFaces() {
    const editor = getMeshEditor();
    if (!editor?.active) return { refusal: NOT_EDITING };
    const selection = editor.selection;
    if (!selection || selection.mode !== 'face') return { refusal: NOT_FACE_MODE };
    if (selection.indices.length === 0) return { refusal: NOTHING_PICKED };
    return { editor, indices: selection.indices, key: `${editor.nodeId}|${selection.indices.join(',')}` };
  }

  function render() {
    const picked = pickedFaces();
    const showPick = !picked.refusal;
    const selectedItems = controller ? selectedAgentItems(controller) : [];
    emptySlot.hidden = showPick;
    pickGroup.hidden = !showPick;
    selectionGroup.hidden = showPick || selectedItems.length === 0;
    if (!selectionGroup.hidden) selectionSummaryLineText.textContent = `Selected: ${itemsSummary(selectedItems)}`;
    if (picked.refusal) emptySlot.textContent = picked.refusal;
    if (showPick) {
      const count = picked.indices.length;
      countLine.textContent = `${count} ${count === 1 ? 'face' : 'faces'} picked.`;
      if (shown && shown.key !== picked.key) shown = null;
    }
    resultGroup.hidden = !shown;
    describeButton.dataset.primary = 'true';
    describeButton.hidden = Boolean(shown);
    attachButton.dataset.primary = 'true';
    attachButton.hidden = !canAttach();
    if (shown) {
      const { outcome, text } = describeStatus(shown.result);
      sentence.textContent = shown.result.sentence;
      statusText.textContent = text;
      status.title = text;
      status.dataset.outcome = outcome;
      ruleText.textContent = JSON.stringify(shown.result.rule);
    }
    chip.hidden = !attached;
    if (attached) {
      chipLabel.textContent = attached.label;
      chip.title = `${attached.label}. ${CHIP_NOTE}.`;
    }
  }

  async function describe() {
    const picked = pickedFaces();
    if (picked.refusal) return null;
    const token = ++pending;
    countLine.textContent = DESCRIBING;
    const { describeFaceSelection } = await import('./mesh-describe-selection.js');
    if (token !== pending) return null;
    const result = describeFaceSelection(picked.editor.cage.mesh, picked.indices);
    shown = { key: picked.key, nodeId: picked.editor.nodeId, result };
    render();
    announce(`${result.sentence}. ${describeStatus(result).text}.`);
    return result;
  }

  function attach() {
    if (!shown || !canAttach()) return null;
    attached = faceRuleItem(shown.nodeId, shown.result);
    usedChatPath = hasChat();
    if (usedChatPath) setAgentAttachment(attached);
    else host().addToChat([attached]);
    render();
    announce(`${CHIP_NOTE}.`);
    return attached;
  }

  function remove() {
    if (!attached) return;
    const item = attached;
    attached = null;
    if (usedChatPath) setAgentAttachment(null);
    else if (typeof host()?.removeFromChat === 'function') host().removeFromChat([item]);
    render();
    announce('Removed the face rule from the next message.');
  }

  async function copy() {
    if (!shown) return;
    const text = `${shown.result.sentence}\n${JSON.stringify(shown.result.rule)}`;
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
      announce('Copied the face rule.');
    } catch {
      announce('Could not copy; open Show rule and copy the text by hand.');
    }
  }

  async function copySelection() {
    const selectedItems = controller ? selectedAgentItems(controller) : [];
    if (selectedItems.length === 0) return;
    const text = `Selected: ${itemsSummary(selectedItems)}\n${selectionMessageBlock(selectedItems)}`;
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
      announce('Copied the selection.');
    } catch {
      announce('Could not copy the selection.');
    }
  }

  // Sending a message takes the attachment, so the chip goes with it.
  const unsubscribe = subscribeAgentAttachment(pendingAttachment => {
    if (pendingAttachment === null && attached && usedChatPath) {
      attached = null;
      render();
    }
  });
  describeButton.addEventListener('click', () => { void describe(); });
  attachButton.addEventListener('click', attach);
  removeButton.addEventListener('click', remove);
  copyButton.addEventListener('click', () => { void copy(); });
  copySelectionButton.addEventListener('click', () => { void copySelection(); });
  render();

  return { element, sync: render, describe, attach, remove, attachment: () => attached, dispose: () => { pending++; unsubscribe(); } };
}

if (!hasStudioTab(TAB_ID)) {
  registerStudioTab({
    id: TAB_ID,
    label: 'Face rule',
    icon: 'agent',
    order: 39,
    workspaces: [{ id: 'build', order: 39 }],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-facerule-body',
    createPanel: createFaceRulePanel,
  });
}

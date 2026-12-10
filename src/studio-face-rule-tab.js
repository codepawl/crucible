// The Face rule tab: with faces picked in Edit mode, "Describe for the agent" turns the pick into a selection rule that finds the
// same faces again after the mesh is rebuilt, shows it as a sentence with whether it is exact, and hands it to the host's agent as
// context for the next message. Nothing here changes the recipe or the history.
import { AGENT_CONTEXT_LIMITS } from './studio-agent-context.js';
import { hasStudioTab, registerStudioStyle, registerStudioTab } from './studio-registry.js';

const TAB_ID = 'face-rule';
const NOT_EDITING = 'Press Tab to edit the mesh, then 3 for face mode, and pick the faces to describe.';
const NOT_FACE_MODE = 'Press 3 for face mode, then pick the faces to describe.';
const NOTHING_PICKED = 'Pick one or more faces to describe.';
const DESCRIBING = 'Finding a rule for the picked faces.';
const ATTACHED = 'Attached to the next message to the agent.';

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
.crucible-studio-facerule-sentence { margin: 0; overflow-wrap: anywhere; }
.crucible-studio-facerule-status { margin: 0; color: var(--studio-muted); overflow-wrap: anywhere; }
.crucible-studio-facerule-status[data-exact="true"] { color: var(--studio-ok); }
.crucible-studio-facerule-status[data-exact="false"] { color: var(--studio-warning); }
.crucible-studio-facerule-rule {
  margin: 0;
  padding: var(--studio-space-8);
  border-radius: var(--studio-radius-control);
  background: var(--studio-surface);
  font-family: var(--studio-mono, ui-monospace, monospace);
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
.crucible-studio-facerule-chip .crucible-studio-icon { inline-size: 16px; block-size: 16px; color: var(--studio-accent); }
.crucible-studio-facerule-chip-label { min-inline-size: 0; overflow-wrap: anywhere; }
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

/** The status line under the sentence: exact, or how far off the closest rule is. */
export function describeStatus(result) {
  if (result.exact) return 'Exact: this rule finds these faces again after the mesh is rebuilt.';
  return `Not exact: it finds ${percent(result.recall)} of the picked faces (recall) and ${percent(result.precision)} of what it selects is picked (precision). The explicit face numbers are the exact fallback, and they break when the mesh is rebuilt.`;
}

/** The context item a host's agent receives: the sentence for the person, the rule for the tools' `select` field. */
export function faceRuleItem(nodeId, result) {
  return {
    kind: 'faces',
    id: nodeId,
    label: result.sentence.slice(0, AGENT_CONTEXT_LIMITS.labelLength),
    rule: result.rule,
    exact: result.exact,
  };
}

export function createFaceRulePanel({ documentReference, announce, builders, getMeshEditor }) {
  const { createElement, createIcon } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-facerule' });
  const emptySlot = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-empty' });
  const describeButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-facerule-describe', textContent: 'Describe for the agent' });
  const countLine = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-status' });
  const sentence = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-sentence', attributes: { 'aria-live': 'polite' } });
  const status = createElement(documentReference, 'p', { className: 'crucible-studio-facerule-status' });
  const ruleText = createElement(documentReference, 'pre', { className: 'crucible-studio-facerule-rule' });
  const attachButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-facerule-attach', textContent: 'Attach to next message' });
  const copyButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-facerule-copy', textContent: 'Copy rule' });
  const chipLabel = createElement(documentReference, 'span', { className: 'crucible-studio-facerule-chip-label' });
  const removeButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-facerule-remove', textContent: 'Remove', attributes: { 'aria-label': 'Remove the face rule from the next message' } });
  const chip = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-chip' }, createIcon(documentReference, 'agent'), chipLabel, removeButton);
  const resultGroup = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-group' },
    sentence, status, ruleText,
    createElement(documentReference, 'div', { className: 'crucible-studio-facerule-actions' }, attachButton, copyButton));
  const pickGroup = createElement(documentReference, 'div', { className: 'crucible-studio-facerule-group' }, countLine, describeButton);
  element.append(emptySlot, pickGroup, resultGroup, chip);

  let shown = null;
  let attached = null;
  let pending = 0;

  const host = () => globalThis.crucibleShell?.agentContext;
  const canAttach = () => typeof host()?.addToChat === 'function';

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
    emptySlot.hidden = showPick;
    pickGroup.hidden = !showPick;
    if (picked.refusal) emptySlot.textContent = picked.refusal;
    if (showPick) {
      const count = picked.indices.length;
      countLine.textContent = `${count} ${count === 1 ? 'face' : 'faces'} picked.`;
      if (shown && shown.key !== picked.key) shown = null;
    }
    resultGroup.hidden = !shown;
    attachButton.hidden = !canAttach();
    if (shown) {
      sentence.textContent = shown.result.sentence;
      status.textContent = describeStatus(shown.result);
      status.dataset.exact = String(shown.result.exact);
      ruleText.textContent = JSON.stringify(shown.result.rule);
    }
    chip.hidden = !attached;
    if (attached) chipLabel.textContent = attached.label;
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
    announce(`${result.sentence}. ${result.exact ? 'Exact.' : 'Not exact.'}`);
    return result;
  }

  function attach() {
    if (!shown || !canAttach()) return null;
    attached = faceRuleItem(shown.nodeId, shown.result);
    host().addToChat([attached]);
    render();
    announce(ATTACHED);
    return attached;
  }

  function remove() {
    if (!attached) return;
    if (typeof host()?.removeFromChat === 'function') host().removeFromChat([attached]);
    attached = null;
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
      announce('Could not copy; select the rule text and copy it by hand.');
    }
  }

  describeButton.addEventListener('click', () => { void describe(); });
  attachButton.addEventListener('click', attach);
  removeButton.addEventListener('click', remove);
  copyButton.addEventListener('click', () => { void copy(); });
  render();

  return { element, sync: render, describe, attach, remove, attachment: () => attached, dispose: () => { pending++; } };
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

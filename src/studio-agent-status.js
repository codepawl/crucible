// What the host reports about the agent, under and beside the Agent card's field: the model, provider, effort and mode as one
// quiet row (the `status` event), and the credit that is left as a small ring (the `usage` event). This file reads both events,
// draws the row, optional model picker and ring and holds no state about the conversation. The newest status replaces the one before
// as a whole, and so does the newest usage: a field a status leaves out disappears.
import { popoverOpeningStyle } from './studio-popover-motion.js';

export const AGENT_STATUS_LIMITS = Object.freeze({
  valueLength: 40,
  unitLength: 20,
  modelIdLength: 120,
  modelLabelLength: 48,
  modelCount: 16,
});

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const ROW_FIELDS = Object.freeze([
  { field: 'model', icon: 'agent' },
  { field: 'provider', icon: 'globe' },
  { field: 'effort', icon: 'speed' },
  { field: 'mode', icon: 'settings' },
]);
const DEFAULT_UNIT = 'credits';
const TIP_GAP = 8;
const TIP_EDGE = 12;
const numberFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const resetFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

function boundedValue(value, longest) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim().slice(0, longest).trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseResetTime(value) {
  const milliseconds = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : undefined;
}

/**
 * The `usage` event as Studio keeps it: `used` (held between 0 and `limit`), `remaining` (limit minus used), `limit`, `unit`
 * ("credits" when missing) and `resetsAt` in milliseconds when it parses. Without a finite `used` and a finite `limit` above zero
 * it is { type: 'usage' } with nothing in it, and the card ignores it: the ring stays as it was.
 */
export function parseAgentUsage(event) {
  const { used, limit } = event;
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    return { type: 'usage' };
  }
  const held = Math.min(Math.max(used, 0), limit);
  const parsed = {
    type: 'usage',
    used: held,
    remaining: limit - held,
    limit,
    unit: boundedValue(event.unit, AGENT_STATUS_LIMITS.unitLength) ?? DEFAULT_UNIT,
  };
  const resetsAt = parseResetTime(event.resetsAt);
  if (resetsAt !== undefined) {
    parsed.resetsAt = resetsAt;
  }
  return parsed;
}

function parseStatusModels(rawModels) {
  if (!Array.isArray(rawModels)) {
    return undefined;
  }
  const models = [];
  const seen = new Set();
  for (const entry of rawModels) {
    if (models.length >= AGENT_STATUS_LIMITS.modelCount) {
      break;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const id = boundedValue(entry.id, AGENT_STATUS_LIMITS.modelIdLength);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const label = boundedValue(entry.label, AGENT_STATUS_LIMITS.modelLabelLength) ?? id.slice(0, AGENT_STATUS_LIMITS.modelLabelLength);
    const parsed = { id, label };
    const provider = boundedValue(entry.provider, AGENT_STATUS_LIMITS.valueLength);
    if (provider !== undefined) {
      parsed.provider = provider;
    }
    if (entry.free === true) {
      parsed.free = true;
    }
    models.push(parsed);
  }
  return models.length > 0 ? models : undefined;
}

/**
 * The `status` event as Studio keeps it: model, provider, effort and mode as trimmed text (up to 40 characters), plus optional
 * `modelId` and `models` for a host model picker. Invalid fields are left out cleanly and never throw.
 */
export function parseAgentStatus(event) {
  const status = { type: 'status' };
  for (const { field } of ROW_FIELDS) {
    const value = boundedValue(event[field], AGENT_STATUS_LIMITS.valueLength);
    if (value !== undefined) {
      status[field] = value;
    }
  }
  const modelId = boundedValue(event.modelId, AGENT_STATUS_LIMITS.modelIdLength);
  if (modelId !== undefined) {
    status.modelId = modelId;
  }
  const models = parseStatusModels(event.models);
  if (models !== undefined) {
    status.models = models;
  }
  return status;
}

/** By the share used: plenty under 50%, half from 50% to under 80%, low from 80% to under 100%, empty at 100%. */
export function agentUsageLevel({ used, limit }) {
  if (used >= limit) {
    return 'empty';
  }
  if (used * 10 >= limit * 8) {
    return 'low';
  }
  return used * 2 >= limit ? 'half' : 'plenty';
}

/** "12 of 50 credits left" and, when the host gave a time, "Resets 1 Dec"; `name` is both as one sentence pair. */
export function describeAgentUsage(usage) {
  const left = `${numberFormat.format(usage.remaining)} of ${numberFormat.format(usage.limit)} ${usage.unit} left`;
  const reset = usage.resetsAt === undefined ? '' : `Resets ${resetFormat.format(usage.resetsAt)}`;
  return { left, reset, name: reset ? `${left}. ${reset}` : left };
}

function createSvgElement(documentReference, tagName, className) {
  const element = documentReference.createElementNS(SVG_NAMESPACE, tagName);
  element.setAttribute('class', className);
  return element;
}

function createRing(documentReference) {
  const ring = createSvgElement(documentReference, 'svg', 'crucible-studio-agent-ring');
  ring.setAttribute('aria-hidden', 'true');
  const track = createSvgElement(documentReference, 'circle', 'crucible-studio-agent-ring-track');
  const arc = createSvgElement(documentReference, 'circle', 'crucible-studio-agent-ring-arc');
  arc.setAttribute('pathLength', '100');
  const mark = createSvgElement(documentReference, 'circle', 'crucible-studio-agent-ring-mark');
  ring.append(track, arc, mark);
  return { ring, arc };
}

/**
 * The row, optional host model picker and the ring of the Agent card. `row` goes under the field, `button` between the field
 * and Send, `popover` and `modelPopover` open in the top layer. `sync(status, usage, options)` updates them cleanly.
 */
export function createAgentStatusBar({
  documentReference,
  createElement,
  createIcon,
  wantsShareInRow = () => false,
  onSelectModel = null,
}) {
  const values = createElement(documentReference, 'div', { className: 'crucible-studio-agent-status-values' });
  const row = createElement(documentReference, 'div', { className: 'crucible-studio-agent-status', hidden: true }, values);
  const { ring, arc } = createRing(documentReference);
  const shareText = createElement(documentReference, 'span');
  const share = createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-share', attributes: { 'aria-hidden': 'true' } }, createIcon(documentReference, 'creditToken'), shareText);
  const button = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-agent-usage', hidden: true }, ring);
  const leftText = createElement(documentReference, 'span');
  const leftLine = createElement(documentReference, 'span', { className: 'crucible-studio-agent-usage-line' }, createIcon(documentReference, 'creditToken'), leftText);
  const resetLine = createElement(documentReference, 'span');
  const popover = createElement(documentReference, 'div', {
    className: 'crucible-studio-popover crucible-studio-agent-usage-tip',
    id: 'crucible-studio-agent-usage-tip',
    attributes: { popover: 'manual', role: 'tooltip' },
  }, leftLine, resetLine);
  const modelPopover = createElement(documentReference, 'div', {
    className: 'crucible-studio-popover crucible-studio-agent-model-menu',
    id: 'crucible-studio-agent-model-menu',
    attributes: { popover: 'manual', role: 'listbox', 'aria-label': 'Models' },
  });

  let tipOpen = false;
  let hovered = false;
  let focused = false;
  let dismissed = false;
  let modelMenuOpen = false;
  let currentStatus = {};
  let isRunning = false;
  let modelTrigger = null;

  function placeTip() {
    const view = documentReference.defaultView;
    const anchor = button.getBoundingClientRect();
    const tip = popover.getBoundingClientRect();
    const opensUpward = anchor.top - tip.height - TIP_GAP >= TIP_EDGE;
    const rightAligned = anchor.right - tip.width;
    const left = Math.min(Math.max(rightAligned, TIP_EDGE), Math.max(view.innerWidth - tip.width - TIP_EDGE, TIP_EDGE));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(opensUpward ? anchor.top - tip.height - TIP_GAP : anchor.bottom + TIP_GAP)}px`;
    const opening = popoverOpeningStyle({ opensUpward, opensLeftward: true });
    popover.style.setProperty('--studio-popover-origin', opening.origin);
    popover.style.setProperty('--studio-popover-shift', opening.shift);
  }

  function closeOnEscape(event) {
    if (event.key !== 'Escape') {
      return;
    }
    event.stopPropagation();
    dismissed = true;
    updateTip();
  }

  function updateTip() {
    const shouldOpen = !button.hidden && !dismissed && (hovered || focused);
    if (shouldOpen === tipOpen) {
      return;
    }
    tipOpen = shouldOpen;
    button.setAttribute('aria-expanded', String(shouldOpen));
    if (shouldOpen) {
      popover.style.left = '0px';
      popover.style.top = '0px';
      popover.showPopover();
      placeTip();
      documentReference.addEventListener('keydown', closeOnEscape, true);
    } else {
      popover.hidePopover();
      documentReference.removeEventListener('keydown', closeOnEscape, true);
    }
  }

  function setEngaged(nextHovered, nextFocused) {
    hovered = nextHovered;
    focused = nextFocused;
    if (!hovered && !focused) {
      dismissed = false;
    }
    updateTip();
  }

  button.addEventListener('pointerenter', () => setEngaged(true, focused));
  button.addEventListener('pointerleave', () => setEngaged(false, focused));
  button.addEventListener('focusin', () => setEngaged(hovered, true));
  button.addEventListener('focusout', () => setEngaged(hovered, false));

  function findActiveModel(status) {
    if (!Array.isArray(status.models)) {
      return null;
    }
    return status.models.find(entry => entry.id === status.modelId || entry.id === status.model || entry.label === status.model) ?? null;
  }

  function placeModelMenu() {
    if (!modelTrigger) {
      return;
    }
    const view = documentReference.defaultView;
    const anchor = modelTrigger.getBoundingClientRect();
    const menu = modelPopover.getBoundingClientRect();
    const opensUpward = anchor.top - menu.height - TIP_GAP >= TIP_EDGE;
    const left = Math.min(Math.max(anchor.left, TIP_EDGE), Math.max(view.innerWidth - menu.width - TIP_EDGE, TIP_EDGE));
    modelPopover.style.left = `${Math.round(left)}px`;
    modelPopover.style.top = `${Math.round(opensUpward ? anchor.top - menu.height - TIP_GAP : anchor.bottom + TIP_GAP)}px`;
    const opening = popoverOpeningStyle({ opensUpward, opensLeftward: false });
    modelPopover.style.setProperty('--studio-popover-origin', opening.origin);
    modelPopover.style.setProperty('--studio-popover-shift', opening.shift);
  }

  function handleModelMenuKeydown(event) {
    if (!modelMenuOpen) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModelMenu({ restoreFocus: true });
      return;
    }
    const options = [...modelPopover.querySelectorAll('.crucible-studio-agent-model-option')];
    if (options.length === 0) {
      return;
    }
    const currentIndex = options.indexOf(documentReference.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      options[(currentIndex + 1) % options.length].focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      options[(currentIndex <= 0 ? options.length - 1 : currentIndex - 1)].focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      options[0].focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      options.at(-1).focus({ preventScroll: true });
    }
  }

  function handleModelMenuOutsidePointer(event) {
    if (!modelMenuOpen) {
      return;
    }
    const target = event.target;
    if (modelPopover.contains(target) || (modelTrigger && modelTrigger.contains(target))) {
      return;
    }
    closeModelMenu();
  }

  function closeModelMenu({ restoreFocus = false } = {}) {
    if (!modelMenuOpen) {
      return;
    }
    modelMenuOpen = false;
    modelPopover.hidePopover();
    documentReference.removeEventListener('keydown', handleModelMenuKeydown, true);
    documentReference.removeEventListener('pointerdown', handleModelMenuOutsidePointer, true);
    if (modelTrigger) {
      modelTrigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) {
        modelTrigger.focus({ preventScroll: true });
      }
    }
  }

  function populateModelMenu() {
    const models = currentStatus.models ?? [];
    const active = findActiveModel(currentStatus);
    const activeId = active?.id ?? currentStatus.modelId ?? currentStatus.model;
    const optionButtons = models.map(entry => {
      const selected = entry.id === activeId || entry.label === activeId;
      const checkSlot = createElement(
        documentReference,
        'span',
        { className: 'crucible-studio-agent-model-check', attributes: { 'aria-hidden': 'true' } },
        ...(selected ? [createIcon(documentReference, 'check')] : []),
      );
      const labelNode = createElement(documentReference, 'span', { className: 'crucible-studio-agent-model-label', textContent: entry.label });
      const mainChildren = [labelNode];
      if (entry.provider) {
        mainChildren.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-model-provider', textContent: entry.provider }));
      }
      const mainNode = createElement(documentReference, 'span', { className: 'crucible-studio-agent-model-main' }, ...mainChildren);
      const optionChildren = [checkSlot, mainNode];
      if (entry.free === true) {
        optionChildren.push(createElement(documentReference, 'span', { className: 'crucible-studio-agent-model-tag', textContent: 'Free' }));
      }
      const option = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-agent-model-option',
        dataset: { modelId: entry.id },
        attributes: { role: 'option', 'aria-selected': selected ? 'true' : 'false' },
      }, ...optionChildren);
      option.addEventListener('click', () => {
        closeModelMenu({ restoreFocus: true });
        if (typeof onSelectModel === 'function') {
          onSelectModel(entry.id);
        }
      });
      return option;
    });
    modelPopover.replaceChildren(...optionButtons);
  }

  function openModelMenu() {
    if (modelMenuOpen || isRunning || !modelTrigger || !Array.isArray(currentStatus.models) || currentStatus.models.length === 0) {
      return;
    }
    populateModelMenu();
    modelMenuOpen = true;
    modelTrigger.setAttribute('aria-expanded', 'true');
    modelPopover.style.left = '0px';
    modelPopover.style.top = '0px';
    modelPopover.showPopover();
    placeModelMenu();
    documentReference.addEventListener('keydown', handleModelMenuKeydown, true);
    documentReference.addEventListener('pointerdown', handleModelMenuOutsidePointer, true);
    const selected = modelPopover.querySelector('[aria-selected="true"]') ?? modelPopover.querySelector('.crucible-studio-agent-model-option');
    selected?.focus({ preventScroll: true });
  }

  // The share left as text at the end of the row, at low and empty only. Off unless the card asks for it (a capture of a look option).
  function shareItems(usage) {
    if (!usage || !wantsShareInRow() || agentUsageLevel(usage) === 'plenty' || agentUsageLevel(usage) === 'half') {
      return [];
    }
    shareText.textContent = `${Math.round((usage.remaining / usage.limit) * 100)}% left`;
    return [share];
  }

  function syncRow(status, usage, { running = false } = {}) {
    currentStatus = status;
    isRunning = running;
    const canSelectModel = typeof onSelectModel === 'function' && Array.isArray(status.models) && status.models.length > 0;
    if (running || !canSelectModel) {
      closeModelMenu();
    }
    const triggerWasFocused = modelTrigger !== null && documentReference.activeElement === modelTrigger;
    const effectiveModelLabel = status.model ?? (canSelectModel ? (findActiveModel(status)?.label ?? status.models[0].label) : undefined);
    let nextTrigger = null;
    const items = [];
    for (const { field, icon } of ROW_FIELDS) {
      const displayValue = field === 'model' ? effectiveModelLabel : status[field];
      if (!displayValue) {
        continue;
      }
      if (field === 'model' && canSelectModel) {
        const trigger = createElement(
          documentReference,
          'button',
          {
            type: 'button',
            className: 'crucible-studio-agent-status-item crucible-studio-agent-model-trigger',
            disabled: running,
            dataset: { field },
            attributes: {
              'aria-haspopup': 'listbox',
              'aria-expanded': modelMenuOpen ? 'true' : 'false',
              'aria-label': `Change model: ${displayValue}`,
            },
          },
          createIcon(documentReference, icon),
          createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-text', textContent: displayValue }),
          createIcon(documentReference, 'expand'),
        );
        trigger.addEventListener('click', () => {
          if (modelMenuOpen) {
            closeModelMenu({ restoreFocus: true });
          } else {
            openModelMenu();
          }
        });
        nextTrigger = trigger;
        items.push(trigger);
      } else {
        items.push(createElement(
          documentReference,
          'span',
          { className: 'crucible-studio-agent-status-item', dataset: { field } },
          createIcon(documentReference, icon),
          createElement(documentReference, 'span', { className: 'crucible-studio-agent-status-text', textContent: displayValue }),
        ));
      }
    }
    modelTrigger = nextTrigger;
    const shown = shareItems(usage);
    values.replaceChildren(...items);
    row.replaceChildren(values, ...shown);
    row.hidden = items.length === 0 && shown.length === 0;
    if (triggerWasFocused && modelTrigger && !modelTrigger.disabled) {
      modelTrigger.focus({ preventScroll: true });
    } else if (modelMenuOpen) {
      populateModelMenu();
      placeModelMenu();
    }
  }

  function syncUsage(usage) {
    button.hidden = !usage;
    if (!usage) {
      setEngaged(false, false);
      return;
    }
    const level = agentUsageLevel(usage);
    const description = describeAgentUsage(usage);
    const share = usage.remaining / usage.limit;
    button.dataset.level = level;
    button.setAttribute('aria-label', description.name);
    arc.style.setProperty('--studio-agent-ring-fill', String(Math.round(share * 1000) / 10));
    leftText.textContent = description.left;
    resetLine.textContent = description.reset;
    resetLine.hidden = description.reset === '';
  }

  return {
    row,
    button,
    popover,
    modelPopover,
    sync(status, usage, options = {}) {
      syncRow(status ?? {}, usage ?? undefined, options);
      syncUsage(usage ?? undefined);
    },
    dispose() {
      closeModelMenu();
      setEngaged(false, false);
    },
  };
}

/** The row, the ring and its popover. Size and stroke of the ring are custom properties of the card, so a look can override them. */
export const AGENT_STATUS_CSS = `
.crucible-studio-agent {
  --studio-agent-ring-size: 20px;
  --studio-agent-ring-stroke: 2.5px;
}
.crucible-studio-agent-bar {
  flex: none;
  display: grid;
  gap: var(--studio-space-8);
  padding: var(--studio-space-8) var(--studio-space-12) var(--studio-space-12);
}
/* One line. The values sit in a wrapping box one line tall with its overflow hidden, so a value that does not fit goes to the hidden second
   line whole, last one first (mode, then effort); the model, first, is cut with an ellipsis only when it alone is wider than the box. */
.crucible-studio-agent-status {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-8);
  min-inline-size: 0;
  color: color-mix(in srgb, var(--studio-text) 76%, var(--studio-panel));
  font-size: 12px;
}
.crucible-studio-agent-status[hidden] { display: none; }
.crucible-studio-agent-status-values {
  display: flex;
  flex-wrap: wrap;
  gap: var(--studio-space-4) var(--studio-space-8);
  min-inline-size: 0;
  block-size: 16px;
  overflow: hidden;
}
.crucible-studio-agent-status-item {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  flex: none;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.crucible-studio-agent-status-item .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
.crucible-studio-agent button.crucible-studio-agent-model-trigger {
  min-block-size: 0;
  block-size: 16px;
  padding: 0 var(--studio-space-4);
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1;
  cursor: pointer;
}
.crucible-studio-agent button.crucible-studio-agent-model-trigger:disabled {
  opacity: 0.55;
  cursor: default;
}
@media (hover: hover) {
  .crucible-studio-agent button.crucible-studio-agent-model-trigger:not(:disabled):hover {
    background: color-mix(in srgb, var(--studio-text) 7%, transparent);
    color: var(--studio-text);
  }
}
.crucible-studio-agent button.crucible-studio-agent-model-trigger:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.crucible-studio-popover.crucible-studio-agent-model-menu {
  gap: var(--studio-space-4);
  min-inline-size: 224px;
  max-inline-size: 280px;
  max-block-size: 260px;
  overflow-y: auto;
  padding: var(--studio-space-8);
}
.crucible-studio-popover button.crucible-studio-agent-model-option {
  display: flex;
  align-items: center;
  gap: var(--studio-space-4);
  width: 100%;
  padding: var(--studio-space-8) var(--studio-space-12);
  border-radius: 8px;
  text-align: left;
}
.crucible-studio-popover button.crucible-studio-agent-model-option[aria-selected="true"] {
  background: color-mix(in srgb, var(--studio-accent) 14%, transparent);
}
.crucible-studio-popover button.crucible-studio-agent-model-option:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.crucible-studio-agent-model-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 14px;
  block-size: 14px;
  color: var(--studio-accent);
}
.crucible-studio-agent-model-check .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
.crucible-studio-agent-model-main {
  flex: 1 1 auto;
  min-inline-size: 0;
  display: grid;
  gap: 2px;
}
.crucible-studio-agent-model-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.crucible-studio-agent-model-provider {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-agent-model-tag {
  flex: none;
  font-size: 11px;
  color: var(--studio-muted);
}
.crucible-studio-agent-status-share {
  display: inline-flex;
  align-items: center;
  gap: var(--studio-space-4);
  font-variant-numeric: tabular-nums;
}
.crucible-studio-agent-status-share .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
.crucible-studio-agent-status-text { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The ring's hit area is as tall as the field and Send beside it; the ring sits in the middle of it. */
.crucible-studio-agent button.crucible-studio-agent-usage {
  flex: none;
  gap: var(--studio-space-4);
  min-block-size: 36px;
  padding: 0 var(--studio-space-8);
  --studio-agent-ring-color: var(--studio-icon);
}
.crucible-studio-agent button.crucible-studio-agent-usage[hidden] { display: none; }
.crucible-studio-agent button.crucible-studio-agent-usage[data-level="half"] { --studio-agent-ring-color: var(--studio-accent); }
.crucible-studio-agent button.crucible-studio-agent-usage[data-level="low"],
.crucible-studio-agent button.crucible-studio-agent-usage[data-level="empty"] { --studio-agent-ring-color: var(--studio-warning); }
@media (hover: hover) {
  .crucible-studio-agent button.crucible-studio-agent-usage:hover { background: color-mix(in srgb, var(--studio-text) 7%, transparent); }
}
.crucible-studio-agent-ring {
  flex: none;
  inline-size: var(--studio-agent-ring-size);
  block-size: var(--studio-agent-ring-size);
  overflow: visible;
  fill: none;
}
/* The geometry is in CSS so the size and the stroke can change without a new drawing. */
.crucible-studio-agent-ring circle {
  cx: calc(var(--studio-agent-ring-size) / 2);
  cy: calc(var(--studio-agent-ring-size) / 2);
  r: calc((var(--studio-agent-ring-size) - var(--studio-agent-ring-stroke)) / 2);
  stroke-width: var(--studio-agent-ring-stroke);
}
.crucible-studio-agent-ring-track { stroke: color-mix(in srgb, var(--studio-text) 22%, transparent); }
.crucible-studio-agent-ring-arc {
  stroke: var(--studio-agent-ring-color);
  stroke-linecap: round;
  stroke-dasharray: var(--studio-agent-ring-fill, 0) 100;
  transform: rotate(-90deg);
  transform-box: fill-box;
  transform-origin: center;
}
/* Plenty, half and low differ by the length of the arc and the colour; empty draws nothing over the track and puts a dot in the middle. */
.crucible-studio-agent-usage[data-level="empty"] .crucible-studio-agent-ring-arc { stroke-opacity: 0; }
.crucible-studio-agent-ring circle.crucible-studio-agent-ring-mark {
  display: none;
  fill: var(--studio-agent-ring-color);
  stroke: none;
  r: calc(var(--studio-agent-ring-size) * 0.12);
}
.crucible-studio-agent-usage[data-level="empty"] .crucible-studio-agent-ring-mark { display: inline; }
@media (prefers-reduced-motion: no-preference) {
  .crucible-studio-agent-ring-arc {
    transition: stroke-dasharray var(--studio-motion-base) var(--studio-ease-out), stroke var(--studio-motion-base) var(--studio-ease-out);
  }
}
.crucible-studio-agent-usage-tip {
  gap: var(--studio-space-4);
  min-inline-size: 0;
  max-inline-size: 240px;
  padding: var(--studio-space-12);
  font-size: 12px;
  white-space: nowrap;
}
.crucible-studio-agent-usage-tip span[hidden] { display: none; }
.crucible-studio-agent-usage-line { display: inline-flex; align-items: center; gap: var(--studio-space-4); }
.crucible-studio-agent-usage-line .crucible-studio-icon { inline-size: 14px; block-size: 14px; }
`;

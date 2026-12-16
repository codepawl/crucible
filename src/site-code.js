import { highlightElement } from './code-highlight.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const COPIED_DURATION_MILLISECONDS = 1600;
const JAVASCRIPT_START_PATTERN = /^(?:import|export|const|let|function|async|class)\s/;
const CODE_SELECTOR = '.command-row code, .command code, .code-block, pre code';
const COPY_BUTTON_SELECTOR = 'button[data-copy], button[data-copy-code], .command-row button';

/** Creates the shared 20x20 bare optical clipboard SVG icon element. */
export function createCopyIcon() {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('class', 'site-copy-icon');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(SVG_NAMESPACE, 'path');
  shape.setAttribute('d', 'M7.5 3.5A1.5 1.5 0 0 1 9 2h6.5A1.5 1.5 0 0 1 17 3.5V12a1.5 1.5 0 0 1-1.5 1.5H14v-1.2h1.5a.3.3 0 0 0 .3-.3V3.5a.3.3 0 0 0-.3-.3H9a.3.3 0 0 0-.3.3V5H7.5V3.5ZM4.5 6.5A1.5 1.5 0 0 0 3 8v8.5A1.5 1.5 0 0 0 4.5 18H11a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 11 6.5H4.5Zm0 1.2H11a.3.3 0 0 1 .3.3v8.5a.3.3 0 0 1-.3.3H4.5a.3.3 0 0 1-.3-.3V8a.3.3 0 0 1 .3-.3Z');
  svg.append(shape);
  return svg;
}

/** Creates the shared 20x20 bare optical check SVG icon shown briefly after copying. */
export function createCheckIcon() {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('class', 'site-copy-icon site-check-icon');
  svg.setAttribute('aria-hidden', 'true');
  const mark = document.createElementNS(SVG_NAMESPACE, 'path');
  mark.setAttribute('d', 'M16.18 5.28a.6.6 0 0 1 .04.85l-7.5 8.25a.6.6 0 0 1-.87.02L3.78 10.4a.6.6 0 1 1 .84-.86l3.63 3.57 7.08-7.79a.6.6 0 0 1 .85-.04Z');
  svg.append(mark);
  return svg;
}

/** Infers highlight language from attributes, container role, or source syntax; returns null when unknown or opted out. */
export function detectCodeLanguage(element) {
  if (!element) return null;
  if (typeof element.matches === 'function' && element.matches('.live-console, .live-editor, .live-editor *, [data-no-highlight]')) return null;
  if (typeof element.closest === 'function' && element.closest('.live-editor, [data-no-highlight]')) return null;

  const explicit = element.dataset?.language ?? element.dataset?.lang;
  if (explicit) return explicit;

  if (element.classList) {
    for (const name of element.classList) {
      if (name.startsWith('language-') && name.length > 'language-'.length) {
        return name.slice('language-'.length);
      }
    }
  }

  if (typeof element.closest === 'function' && element.closest('.command-row, .command')) return 'shell';

  const trimmed = String(element.textContent ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith('<')) return 'xml';
  if (JAVASCRIPT_START_PATTERN.test(trimmed)) return 'javascript';
  return null;
}

/** Copies `text` to the clipboard and temporarily swaps the button icon and label to a check confirmation. */
export async function copyTextWithFeedback(button, text, copiedLabel = 'Copied', sourceElement = null) {
  if (!button._originalCopyNodes) {
    button._originalCopyNodes = [...button.childNodes];
  }
  const originalNodes = button._originalCopyNodes;
  if (button._copyResetTimer) {
    clearTimeout(button._copyResetTimer);
  }
  try {
    await navigator.clipboard.writeText(text);
    button.replaceChildren(createCheckIcon(), document.createTextNode(copiedLabel));
  } catch {
    if (sourceElement && typeof getSelection === 'function') {
      getSelection().selectAllChildren(sourceElement);
    }
    button.textContent = 'Copy failed';
  }
  button._copyResetTimer = setTimeout(() => {
    button.replaceChildren(...originalNodes);
    button._copyResetTimer = null;
  }, COPIED_DURATION_MILLISECONDS);
}

function resolveCopyPayload(button) {
  if (button.dataset?.copy !== undefined) {
    return { text: button.dataset.copy, sourceElement: null };
  }
  const targetId = button.dataset?.copyCode;
  if (targetId && typeof document !== 'undefined') {
    const target = document.getElementById(targetId);
    if (target) return { text: target.textContent ?? '', sourceElement: target };
  }
  const holder = typeof button.closest === 'function'
    ? button.closest('.command-row, .command, .code-wrap, .code-block')
    : null;
  const source = holder?.querySelector('code, pre') ?? null;
  return { text: source?.textContent ?? '', sourceElement: source };
}

/** Highlights unhighlighted code/command elements and mounts copy icons + handlers inside `root`. */
export function enhanceCodeBlocks(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  for (const element of root.querySelectorAll(CODE_SELECTOR)) {
    if (element.classList?.contains('code-block') && element.querySelector('pre, code')) continue;
    const sourceText = element.textContent ?? '';
    if (element.classList?.contains('hljs') && element.dataset?.highlightedText === sourceText) continue;
    const language = detectCodeLanguage(element);
    if (!language) continue;
    highlightElement(element, language);
    if (element.dataset) element.dataset.highlightedText = sourceText;
  }

  for (const button of root.querySelectorAll(COPY_BUTTON_SELECTOR)) {
    if (!button.querySelector('svg') && typeof button.prepend === 'function') {
      button.prepend(createCopyIcon());
    }
    if (button.dataset?.copyBound) continue;
    if (button.dataset) button.dataset.copyBound = '1';
    button.addEventListener('click', () => {
      const { text, sourceElement } = resolveCopyPayload(button);
      const copiedLabel = button.dataset?.copiedLabel || 'Copied';
      void copyTextWithFeedback(button, text, copiedLabel, sourceElement);
    });
  }
}

/** Runs `enhanceCodeBlocks` on `root` immediately and whenever dynamic content is added. */
export function observeCodeBlocks(root = typeof document !== 'undefined' ? document.body : null) {
  if (!root) return null;
  enhanceCodeBlocks(root);
  if (typeof MutationObserver !== 'function') return null;

  let enhancing = false;
  let queued = false;
  const runPass = () => {
    queued = false;
    if (enhancing) return;
    enhancing = true;
    try {
      enhanceCodeBlocks(root);
    } finally {
      enhancing = false;
    }
  };
  const observer = new MutationObserver(() => {
    if (enhancing || queued) return;
    queued = true;
    queueMicrotask(runPass);
  });
  observer.observe(root, { childList: true, subtree: true });
  return observer;
}

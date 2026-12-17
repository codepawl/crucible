import highlight from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import xml from 'highlight.js/lib/languages/xml';

// highlight.js's bash grammar leaves a plain command such as `npm install pkg` uncoloured, so the site's commands get a
// small grammar of their own: the program, its subcommand, flags, numbers and package specifiers.
function shell() {
  return {
    name: 'Shell',
    contains: [
      { className: 'comment', begin: /#/, end: /$/ },
      { className: 'built_in', begin: /^\s*[\w.-]+/, starts: { end: /$/, returnEnd: true, contains: [
        { className: 'keyword', begin: /(?<=^\s*[\w.-]+\s+)\w[\w-]*/ },
        { className: 'attr', begin: /\s--?[\w-]+/ },
        { className: 'string', begin: /'/, end: /'/ },
        { className: 'string', begin: /"/, end: /"/ },
        { className: 'string', begin: /[\w.-]*@[\w@/.:^~-]+/ },
        { className: 'number', begin: /\b\d+(\.\d+)*\b/ },
      ] } },
    ],
  };
}

highlight.registerLanguage('javascript', javascript);
highlight.registerLanguage('json', json);
highlight.registerLanguage('xml', xml);
highlight.registerLanguage('shell', shell);
highlight.registerAliases(['bash', 'sh'], { languageName: 'shell' });

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/** Parse a 1-based line range string like "2,4-6" into a Set of line numbers. */
export function parseHighlightLines(spec) {
  const active = new Set();
  if (!spec) return active;
  for (const part of String(spec).split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start > 0 && end >= start && end - start <= 500) {
        for (let lineNumber = start; lineNumber <= end; lineNumber++) active.add(lineNumber);
      }
      continue;
    }
    const single = Number(trimmed);
    if (Number.isInteger(single) && single > 0) active.add(single);
  }
  return active;
}

/** Wrap highlighted HTML lines in `.code-line` spans, marking 1-based `activeLines` with `.is-active-line`. */
export function wrapHighlightedLines(html, activeLines) {
  const lines = String(html).split('\n');
  const openTags = [];
  const wrapped = lines.map((line, index) => {
    const prefix = openTags.join('');
    const tagPattern = /<\/?span\b[^>]*>/g;
    for (const match of line.matchAll(tagPattern)) {
      const token = match[0];
      if (token.startsWith('</')) openTags.pop();
      else openTags.push(token);
    }
    const suffix = '</span>'.repeat(openTags.length);
    const activeClass = activeLines.has(index + 1) ? ' is-active-line' : '';
    const content = `${prefix}${line}${suffix}` || ' ';
    return `<span class="code-line${activeClass}">${content}</span>`;
  });
  return wrapped.join('\n');
}

/** Return highlighted HTML for source in a registered language; any other language gives the escaped source. */
export function highlightCode(source, language, highlightLines = null) {
  const highlighted = !highlight.getLanguage(language)
    ? escapeHtml(String(source))
    : highlight.highlight(source, { language }).value;
  const activeLines = highlightLines instanceof Set ? highlightLines : parseHighlightLines(highlightLines);
  return activeLines.size > 0 ? wrapHighlightedLines(highlighted, activeLines) : highlighted;
}

/** Colour a code element's own text in place. */
export function highlightElement(element, language, options = {}) {
  const highlightSpec = options.highlightLines
    ?? element.dataset?.highlightLines
    ?? (typeof element.closest === 'function' ? element.closest('[data-highlight-lines]')?.dataset?.highlightLines : undefined);
  element.innerHTML = highlightCode(element.textContent, language, highlightSpec);
  element.classList.add('hljs');
  if (highlight.getLanguage(language)) element.classList.add(`language-${language}`);
}

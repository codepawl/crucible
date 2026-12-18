// Inline Markdown for the docs page: code spans, bold and links.

const SITE_ORIGIN = 'https://crucible.codepawl.com';
const CODE_SPAN = /`[^`]+`/g;
const CODE_PLACEHOLDER = /\u0000(\d+)\u0000/g;

export function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function linkMarkup(match, label, href) {
  const external = /^https?:/.test(href) && new URL(href, SITE_ORIGIN).origin !== SITE_ORIGIN;
  return `<a href="${href}"${external ? ' rel="noopener"' : ''}>${label}</a>`;
}

// Code spans become placeholders first, so `**` or `[x](y)` inside code stays literal while a link whose text holds
// code, such as [`/llms.txt`](/llms.txt), still becomes a link.
export function inline(value) {
  const codeSpans = [];
  const withPlaceholders = value.replace(CODE_SPAN, span => {
    codeSpans.push(`<code>${escapeHtml(span.slice(1, -1))}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  return escapeHtml(withPlaceholders)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, linkMarkup)
    .replace(CODE_PLACEHOLDER, (match, index) => codeSpans[Number(index)]);
}

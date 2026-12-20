// Markdown table to HTML for the docs page. Each body cell carries its column name in data-label, so a phone can show a
// table as one labelled card per row (documentation.css, .table-wide).

const DELIMITER_ROW = /^\|[\s:|-]+\|$/;

const CODE_SPAN = /<code>([^<]*)<\/code>/g;

/** Lets a long path or key in a code span break after a separator, keeping short identifiers intact. */
export function addPathBreaks(html) {
  return html.replace(CODE_SPAN, (match, text) => {
    if (text.length <= 20 && !/[/\\.]/.test(text)) return match;
    return `<code>${text.replace(/([/\\_.])(?=[^/\\_.])/g, '$1<wbr>')}</code>`;
  });
}

/** The cells of each row, the header row first. */
export function markdownTableRows(paragraph) {
  return paragraph.split('\n')
    .filter(row => !DELIMITER_ROW.test(row))
    .map(row => row.split('|').slice(1, -1).map(cell => cell.trim()));
}

/**
 * Returns `{ html, wide }`. `formatCell` turns cell markdown into inline HTML, and `escapeAttribute` escapes the plain
 * column name for the data-label attribute.
 */
export function markdownTableMarkup(paragraph, formatCell, escapeAttribute) {
  const [columnNames = [], ...bodyRows] = markdownTableRows(paragraph);
  const headerRow = `<tr>${columnNames.map(name => `<th>${formatCell(name)}</th>`).join('')}</tr>`;
  const bodyMarkup = bodyRows.map(cells => {
    const cellMarkup = cells.map((cell, columnIndex) => {
      const label = escapeAttribute((columnNames[columnIndex] ?? '').replace(/[`*]/g, ''));
      return `<td data-label="${label}">${addPathBreaks(formatCell(cell))}</td>`;
    });
    return `<tr>${cellMarkup.join('')}</tr>`;
  });
  return {
    html: `<thead>${headerRow}</thead><tbody>${bodyMarkup.join('')}</tbody>`,
    wide: columnNames.length > 1,
  };
}

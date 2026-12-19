// Writes the recipe pages of the site (site/recipes.html and site/recipe-<slug>.html) from scripts/recipe-catalog.mjs and the recipe
// files in public/recipes/. The code block on a page is the recipe file's own text, so the page shows exactly what the pictures were
// drawn from; tests/site-recipes.test.js fails when a page and its file disagree.
// Usage: node scripts/make-recipe-pages.mjs        write the pages
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyChrome, THEME_COLOR_META } from './site-chrome.mjs';
import { beforeSource, RECIPES, recipeSource } from './recipe-catalog.mjs';

const siteFolder = fileURLToPath(new URL('../site/', import.meta.url));
const ORIGIN = 'https://crucible.codepawl.com';

export function pageFileName(slug) {
  return `recipe-${slug}.html`;
}

export function pagePath(slug) {
  return `/recipe-${slug}`;
}

export function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function pageShell({ title, description, path, image = '/og.jpg', body }) {
  const canonicalUrl = `${ORIGIN}${path}`;
  const imageUrl = `${ORIGIN}${image}`;
  const fullTitle = `${title} - Crucible`;
  const page = `<!doctype html>
<html lang="en" data-theme="crucible">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    ${THEME_COLOR_META}
    <meta name="description" content="${escapeHtml(description)}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Crucible" />
    <meta property="og:title" content="${escapeHtml(fullTitle)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${canonicalUrl}" />
    <meta property="og:image" content="${imageUrl}" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="canonical" href="${canonicalUrl}" />
    <title>${escapeHtml(fullTitle)}</title>
    <link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" /><link rel="icon" href="/favicon.ico?v=2" sizes="48x48" /><link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  </head>
  <body class="site themed recipes">
    <a class="skip-link" href="#content">Skip to content</a>
    <!-- site-chrome:header --><!-- /site-chrome:header -->
    <main id="content">
${body}
    </main>
    <!-- site-chrome:footer --><!-- /site-chrome:footer -->
    <script type="module" src="/src/recipes.js"></script>
  </body>
</html>
`;
  return applyChrome(page, path.replace(/^\//, '').replace(/\.html$/, ''));
}

function codeBlock({ id, heading, note = '', source }) {
  const noteLine = note ? `\n        <p class="recipe-code-note">${note}</p>` : '';
  return `      <section class="recipe-code" aria-labelledby="${id}-title">
        <div class="recipe-code-heading"><h2 id="${id}-title">${escapeHtml(heading)}</h2><button type="button" data-copy-code="${id}">Copy</button></div>${noteLine}
        <pre><code id="${id}">${escapeHtml(source)}</code></pre>
      </section>`;
}

function cardImageOf(recipe) {
  if (recipe.frames.length === 1) return recipe.frames[0].image ?? `/recipes/${recipe.slug}.webp`;
  return `/recipes/${recipe.slug}-after.webp`;
}

function stillFigure(recipe) {
  const [frame] = recipe.frames;
  return `      <figure class="recipe-still"><img src="${cardImageOf(recipe)}" width="1920" height="1080" alt="${escapeHtml(`${recipe.title}: ${frame.label}`)}" /></figure>`;
}

function compareFigure(recipe) {
  const [before, after] = recipe.frames;
  return `      <div class="recipe-compare" data-recipe-compare style="--compare: 50%">
        <img class="recipe-compare-after" src="/recipes/${recipe.slug}-${after.id}.webp" width="1920" height="1080" alt="${escapeHtml(`${recipe.title}: ${after.label}`)}" />
        <div class="recipe-compare-before">
          <img src="/recipes/${recipe.slug}-${before.id}.webp" width="1920" height="1080" alt="${escapeHtml(`${recipe.title}: ${before.label}`)}" />
        </div>
        <div class="recipe-compare-line" aria-hidden="true"><span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4-4 4 4 4M10 4l4 4-4 4"/></svg></span></div>
        <span class="recipe-compare-label before">${escapeHtml(before.label)}</span>
        <span class="recipe-compare-label after">${escapeHtml(after.label)}</span>
        <input class="recipe-compare-slider" type="range" min="0" max="100" value="50" aria-label="Compare ${escapeHtml(before.label)} and ${escapeHtml(after.label)}" />
      </div>`;
}

// The page opens on one picture: the clip when the recipe has one, else the comparison or the still. A clip's comparison
// follows the notes, so every page reads picture, notes, code.
function mediaSections(recipe) {
  if (recipe.frames.length === 1) return { hero: stillFigure(recipe), afterNotes: '' };
  if (!recipe.clip) return { hero: compareFigure(recipe), afterNotes: '' };
  const poster = `/recipes/${recipe.slug}-${recipe.frames[0].id}.webp`;
  const clip = `      <video class="recipe-clip" src="/recipes/${recipe.slug}.mp4" poster="${poster}" width="960" height="540" muted loop playsinline autoplay aria-label="${escapeHtml(`${recipe.title}, rendered by Crucible`)}"></video>`;
  return { hero: clip, afterNotes: `\n${compareFigure(recipe)}` };
}

export function renderRecipePage(recipe) {
  const path = pagePath(recipe.slug);
  const whyLines = recipe.why.map(line => `<p>${escapeHtml(line)}</p>`).join('');
  const before = beforeSource(recipe.slug);
  const [beforeFrame, afterFrame] = recipe.frames;
  const sceneHeading = before ? `Scene code for “${afterFrame.label}”` : 'Scene code';
  const blocks = [codeBlock({ id: 'scene-code', heading: sceneHeading, source: recipeSource(recipe.slug) })];
  if (before) {
    const note = `Send these environment fields in a <code>scene_apply</code> <code>set-environment</code> operation to get the “${escapeHtml(beforeFrame.label)}” picture.`;
    blocks.push(codeBlock({ id: 'before-code', heading: `Change it to “${beforeFrame.label}”`, note, source: before }));
  }
  const { hero, afterNotes } = mediaSections(recipe);
  const body = `      <header class="page-hero">
        <p class="recipe-back"><a href="/recipes"><svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M8.85 4.65a.5.5 0 0 0-.7 0l-5 5a.5.5 0 0 0 0 .7l5 5a.5.5 0 0 0 .7-.7L4.71 10.5H16.5a.5.5 0 0 0 0-1H4.71l4.14-4.15a.5.5 0 0 0 0-.7Z"/></svg>Recipes</a></p>
        <h1>${escapeHtml(recipe.title)}</h1>
      </header>
${hero}
      <div class="recipe-why">${whyLines}</div>${afterNotes}
${blocks.join('\n')}
      <p class="recipe-file"><a href="/recipes/${recipe.slug}.json" download><svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M10 3a.6.6 0 0 1 .6.6v8.15l2.78-2.77a.6.6 0 1 1 .84.84l-3.8 3.8a.6.6 0 0 1-.84 0l-3.8-3.8a.6.6 0 0 1 .84-.84l2.78 2.77V3.6A.6.6 0 0 1 10 3ZM4.2 15.6a.6.6 0 0 1 .6-.6h10.4a.6.6 0 1 1 0 1.2H4.8a.6.6 0 0 1-.6-.6Z"/></svg>Download ${recipe.slug}.json</a><span>Paste it into <code>scene_create</code> as <code>recipe</code>.</span></p>`;
  return pageShell({ title: recipe.title, description: recipe.summary, path, image: cardImageOf(recipe), body });
}

export function renderIndexPage() {
  const arrowRight = '<svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M11.15 4.65a.5.5 0 0 1 .7 0l5 5a.5.5 0 0 1 0 .7l-5 5a.5.5 0 0 1-.7-.7L15.29 10.5H3.5a.5.5 0 0 1 0-1h11.79l-4.14-4.15a.5.5 0 0 1 0-.7Z"/></svg>';
  const cards = RECIPES.map(recipe => `        <a class="recipe-card" href="${pagePath(recipe.slug)}">
          <img src="${cardImageOf(recipe)}" width="1920" height="1080" alt="" loading="lazy" />
          <h2>${escapeHtml(recipe.title)}</h2>
          <p>${escapeHtml(recipe.summary)}</p>
          <span class="recipe-card-meta"><span>Inspect blueprint</span>${arrowRight}</span>
        </a>`).join('\n');
  const body = `      <header class="page-hero">
        <h1>Recipes</h1>
        <p class="page-lede lede">Short scene blueprints rendered by Crucible. Scrub before and after, inspect the JSON, or drop it into <code>scene_create</code>.</p>
      </header>
      <div class="recipe-list">
${cards}
      </div>
      <section class="recipes-cta-band" aria-labelledby="recipes-cta-title">
        <div>
          <h2 id="recipes-cta-title">Run any recipe straight from your agent</h2>
          <p>Open them in Crucible Studio on the web or connect the MCP server to render and tweak these scenes live.</p>
        </div>
        <a class="molten-cta" href="/docs#install"><span>Install Crucible</span>${arrowRight}</a>
      </section>`;
  return pageShell({ title: 'Recipes', description: 'One rendering technique per page: a before and after picture, why it matters and the scene code that made it.', path: '/recipes', body });
}

export function renderRecipePages() {
  const pages = { 'recipes.html': renderIndexPage() };
  for (const recipe of RECIPES) pages[pageFileName(recipe.slug)] = renderRecipePage(recipe);
  return pages;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const [fileName, html] of Object.entries(renderRecipePages())) {
    writeFileSync(`${siteFolder}${fileName}`, html);
    console.log(`wrote site/${fileName}`);
  }
}

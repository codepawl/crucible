import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { sitePages } from './scripts/vite-site-pages.mjs';
import { generatedFiles } from './scripts/vite-generated-files.mjs';
import { createWatchIgnore } from './scripts/vite-watch-ignore.mjs';
import { fileURLToPath } from 'node:url';

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// VITE_LOCAL_FOLDERS lists folders (separated by the platform path delimiter) that the dev server also serves, read only, under
// /@local/<folder name>/..., for example the folder of a GLB opened in bench/flicker/index.html. Unset, nothing outside the project
// is served. Vite's own /@fs/ route cannot reach another drive on Windows.
function serveLocalFolders() {
  const folders = (process.env.VITE_LOCAL_FOLDERS ?? '').split(path.delimiter).filter(Boolean).map(folder => path.resolve(folder));
  return {
    name: 'serve-local-folders',
    configureServer(server) {
      server.middlewares.use('/@local', (request, response, next) => {
        const relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\//, '');
        const [folderName, ...rest] = relative.split('/');
        const root = folders.find(folder => path.basename(folder) === folderName);
        const file = root && path.resolve(root, ...rest);
        if (!file || !file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        response.setHeader('Content-Type', 'application/octet-stream');
        response.setHeader('Content-Length', fs.statSync(file).size);
        fs.createReadStream(file).pipe(response);
      });
    },
  };
}

function docLearnIndex() {
  const virtualId = 'virtual:doc-learn-index';
  const resolvedId = `\0${virtualId}`;
  return {
    name: 'doc-learn-index',
    resolveId(id) {
      if (id === virtualId) return resolvedId;
    },
    load(id) {
      if (id !== resolvedId) return;
      const folder = path.resolve('docs/learn');
      const entries = fs.readdirSync(folder)
        .filter(name => name.endsWith('.md'))
        .map(name => {
          const text = fs.readFileSync(path.join(folder, name), 'utf8').replace(/\r\n/g, '\n');
          const slug = name.slice(0, -3);
          const title = text.match(/^# (.+)$/m)?.[1].trim() ?? slug;
          return { id: slug, title };
        });
      return `export default ${JSON.stringify(entries)};`;
    },
  };
}

export default defineConfig({
  plugins: [serveLocalFolders(), docLearnIndex(), sitePages(), generatedFiles()],
  // Test files start dev servers side by side in one project. Sharing node_modules/.vite, one server optimizing dependencies again
  // made the others answer 504 Outdated Optimize Dep and left their pages loading (#4212), so each test server gets its own folder.
  cacheDir: process.env.CRUCIBLE_VITE_CACHE_DIR || undefined,
  server: { headers, watch: { ignored: [createWatchIgnore(path.dirname(fileURLToPath(import.meta.url)))] } },
  // Scan only the project's own pages. Agent worktrees under .claude hold hundreds of copies of them and made the first page load take 13 s.
  // The browser denoiser page imports `denoiser`, which is installed by hand (bench/reference/denoise-browser.mjs). Scanning it
  // failed the whole scan, so gl-matrix was found at runtime and Vite reloaded pages in the middle of tests (issue #314).
  optimizeDeps: {
    entries: ['site/*.html', 'bench/**/*.html', '!bench/reference/denoise-browser/**'],
    include: ['gl-matrix'],
  },
  preview: { headers },
  build: {
    rolldownOptions: {
      input: {
        home: 'site/index.html',
        install: 'site/install.html',
        downloads: 'site/downloads.html',
        object: 'site/object.html',
        nature: 'site/nature.html',
        film: 'site/film.html',
        motion: 'site/motion.html',
        modeling: 'site/modeling.html',
        view2d: 'site/view2d.html',
        assets: 'site/assets.html',
        guide: 'site/getting-started.html',
        recipes: 'site/recipes.html',
        recipeHdriLighting: 'site/recipe-hdri-lighting.html',
        recipeViewTransform: 'site/recipe-view-transform.html',
        recipeDollyZoom: 'site/recipe-dolly-zoom.html',
        recipeCumulusTowers: 'site/recipe-cumulus-towers.html',
        docs: 'site/docs.html',
        changelog: 'site/changelog.html',
        showcase: 'site/showcase.html',
        marketplace: 'site/marketplace.html',
        pricing: 'site/pricing.html',
        file: 'site/file.html',
      },
    },
  },
});

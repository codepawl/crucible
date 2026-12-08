import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import test from 'node:test';
import { publishedDocuments } from '../scripts/published-documents.mjs';

const repositoryRoot = join(import.meta.dirname, '..');
const SOURCE_EXTENSIONS = /\.(js|mjs|css)$/;
const CODE_SEARCH_EXTENSIONS = /\.(js|mjs|cjs|ts|tsx|jsx|json|html|md|yml|yaml|txt|py)$/;
const VIETNAMESE_SPECIFIC_LETTERS = /[ăâđêôơưĂÂĐÊÔƠƯ]/;

function walkFiles(folderPath, extensionPattern) {
  const results = [];
  for (const entry of readdirSync(folderPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'target') continue;
    const fullPath = join(folderPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, extensionPattern));
    } else if (extensionPattern.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function collectCorpus(relativeFolders, extraRelativeFiles = []) {
  const documents = [];
  for (const relativeFolder of relativeFolders) {
    const folderPath = join(repositoryRoot, relativeFolder);
    for (const filePath of walkFiles(folderPath, CODE_SEARCH_EXTENSIONS)) {
      documents.push({
        relativePath: relative(repositoryRoot, filePath).replace(/\\/g, '/'),
        content: readFileSync(filePath, 'utf8'),
      });
    }
  }
  for (const relativeFile of extraRelativeFiles) {
    const filePath = join(repositoryRoot, relativeFile);
    documents.push({
      relativePath: relativeFile,
      content: readFileSync(filePath, 'utf8'),
    });
  }
  return documents;
}

function ignoreLineMatchesFile(ignoreLine, fileName) {
  if (!ignoreLine.startsWith('public/')) return false;
  const pattern = ignoreLine.slice('public/'.length).trim();
  if (!pattern) return false;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`).test(fileName);
}

test('every declared package dependency is referenced in code, tests or tooling', () => {
  const packageManifest = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'));
  const declaredPackages = [
    ...Object.keys(packageManifest.dependencies ?? {}),
    ...Object.keys(packageManifest.devDependencies ?? {}),
  ];
  const corpus = collectCorpus(
    ['src', 'bin', 'packages', 'site', 'scripts', 'tests', 'bench', '.github'],
    ['vite.config.js'],
  );
  const unusedPackages = declaredPackages.filter(
    (packageName) => !corpus.some((document) => document.content.includes(packageName)),
  );
  assert.deepEqual(
    unusedPackages,
    [],
    `Remove unused package.json dependencies: ${unusedPackages.join(', ')}`,
  );
});

test('non-markdown published assets copied into public/ are gitignored', () => {
  const ignoreLines = readFileSync(join(repositoryRoot, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const copiedAssets = publishedDocuments.filter((entry) => !entry.endsWith('.md'));
  const unignoredAssets = copiedAssets.filter(
    (assetName) => !ignoreLines.some((ignoreLine) => ignoreLineMatchesFile(ignoreLine, assetName)),
  );
  assert.deepEqual(
    unignoredAssets,
    [],
    `Ignore copied public/ build assets in .gitignore: ${unignoredAssets.join(', ')}`,
  );
});

test('public docs contain no Vietnamese-only guides or internal checklists', () => {
  const docFiles = walkFiles(join(repositoryRoot, 'docs'), /\.md$/);
  const unexpectedDocs = docFiles
    .filter((filePath) => {
      const relativePath = relative(repositoryRoot, filePath).replace(/\\/g, '/');
      if (relativePath.endsWith('-vi.md')) return true;
      return VIETNAMESE_SPECIFIC_LETTERS.test(readFileSync(filePath, 'utf8'));
    })
    .map((filePath) => relative(repositoryRoot, filePath).replace(/\\/g, '/'));
  assert.deepEqual(
    unexpectedDocs,
    [],
    `Keep docs/ English-only (remove internal Vietnamese notes): ${unexpectedDocs.join(', ')}`,
  );
});

test('every HTML harness under scripts/ is referenced outside itself', () => {
  const scriptHtmlFiles = readdirSync(join(repositoryRoot, 'scripts'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => `scripts/${entry.name}`);
  const corpus = collectCorpus(
    ['scripts', 'tests', 'docs', 'site', '.github'],
    ['package.json'],
  );
  const orphanPages = scriptHtmlFiles.filter((relativePath) => {
    const fileName = basename(relativePath);
    return !corpus.some(
      (document) => document.relativePath !== relativePath && document.content.includes(fileName),
    );
  });
  assert.deepEqual(
    orphanPages,
    [],
    `Remove unreferenced script HTML harnesses: ${orphanPages.join(', ')}`,
  );
});

test('every source file under src/ is referenced outside itself', () => {
  const sourceFiles = walkFiles(join(repositoryRoot, 'src'), SOURCE_EXTENSIONS).map(
    (filePath) => relative(repositoryRoot, filePath).replace(/\\/g, '/'),
  );
  const corpus = collectCorpus(
    ['src', 'bin', 'packages', 'site', 'scripts', 'tests', 'docs', '.github'],
    ['package.json', 'vite.config.js'],
  );
  const deadSourceFiles = sourceFiles.filter((relativePath) => {
    const fileName = basename(relativePath);
    return !corpus.some(
      (document) => document.relativePath !== relativePath && document.content.includes(fileName),
    );
  });
  assert.deepEqual(
    deadSourceFiles,
    [],
    `Remove or wire up unreferenced src/ files: ${deadSourceFiles.join(', ')}`,
  );
});

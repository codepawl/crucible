import './site-tokens.css';
import './brand-fonts.css';
import './site-chrome.css';
import './landing.css';
import { highlightElement } from './code-highlight.js';
import { copyTextWithFeedback, createCopyIcon, observeCodeBlocks } from './site-code.js';
import { beatIndexAt, prefersStillStory } from './landing-story.js';
import { legacyInstallRedirectUrl } from './site-desktop-install.js';

const legacyInstallTarget = legacyInstallRedirectUrl(window.location);
if (legacyInstallTarget) {
  window.location.replace(legacyInstallTarget);
}

const PACKAGE_COMMANDS = { npm: 'npm install', pnpm: 'pnpm add', yarn: 'yarn add', bun: 'bun add' };
const MCP_SETUP_COMMAND = 'npx -y --package @codepawlhq/crucible crucible-mcp --backend gpu --memory 192';
const SHUFFLE_PROMPTS = [
  'Build a sunlit forest cabin with volumetric god rays, pine trees, and morning mist',
  'Create an exploded cutaway of a vintage brass microscope on a clean studio backdrop',
  'Retopologize a scanned sculpture into clean quads, unwrap UV islands, and bake normal maps',
  'Set up a 6-second turntable render of a matte ceramic coffee dripper with soft rim lighting',
  'Stage a sunlit container port with quay cranes, harbor water reflections, and AgX film look',
  'Light a concrete courtyard at golden hour with baked bounce light and subtle foliage sway',
];
// The hero region the scene keeps clear for the words: on a wide screen the right part, on a tall one the top.
const HERO_REGION_WIDE = { centreX: 0.72, centreY: 0.5, widthShare: 0.56, heightShare: 1 };
const HERO_REGION_TALL = { centreX: 0.5, centreY: 0.22, widthShare: 1, heightShare: 0.44 };

const page = document.getElementById('page');
const story = document.getElementById('story');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrowScreen = matchMedia('(max-width: 820px)');
const compactScreen = matchMedia('(max-width: 520px)');

// ---- Release: the version, the install command and the commit come from release.json ----

const release = { status: 'loading', data: null, packageManager: 'npm' };

function validateRelease(data) {
  for (const key of ['version', 'installCommand', 'commit']) {
    if (typeof data[key] !== 'string' || !data[key].trim()) throw new Error(`Missing release field: ${key}`);
  }
  if (!/^[a-f0-9]{7,40}$/i.test(data.commit)) throw new Error('Invalid release commit.');
  return data;
}

function installCommandText() {
  return release.data.installCommand.replace(/^npm install/, PACKAGE_COMMANDS[release.packageManager]);
}

function showRelease() {
  const ready = release.status === 'ready';
  for (const element of document.querySelectorAll('[data-release-version]')) {
    element.textContent = ready ? `v${release.data.version}` : release.status === 'error' ? 'Release unavailable' : 'Loading release';
  }
  const installCommand = document.getElementById('package-command');
  if (ready && installCommand) {
    installCommand.textContent = installCommandText();
    highlightElement(installCommand, 'shell');
  }
  for (const button of document.querySelectorAll('[data-package-manager]')) {
    button.setAttribute('aria-pressed', String(button.dataset.packageManager === release.packageManager));
  }
  for (const link of document.querySelectorAll('[data-release-commit]')) {
    if (!ready) continue;
    link.href = `https://github.com/codepawl/crucible/commit/${release.data.commit}`;
    link.textContent = `Commit ${release.data.commit.slice(0, 7)}`;
  }
  for (const feedback of document.querySelectorAll('.release-feedback')) feedback.hidden = release.status !== 'error';
  for (const retry of document.querySelectorAll('[data-release-retry]')) retry.hidden = release.status !== 'error';
  for (const message of document.querySelectorAll('[data-release-status]')) {
    message.textContent = release.status === 'error' ? 'Release information could not load. Retry to get the current files.' : '';
  }
}

async function loadRelease() {
  release.status = 'loading';
  showRelease();
  try {
    const response = await fetch('./release.json', { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Release endpoint returned ${response.status}.`);
    release.data = validateRelease(await response.json());
    release.status = 'ready';
  } catch {
    release.status = 'error';
  }
  showRelease();
}

for (const button of document.querySelectorAll('[data-package-manager]')) {
  button.addEventListener('click', () => {
    release.packageManager = button.dataset.packageManager;
    showRelease();
  });
}
for (const retry of document.querySelectorAll('[data-release-retry]')) retry.addEventListener('click', loadRelease);
window.__home = { state: release, loadRelease };
loadRelease();
window.addEventListener('pageshow', (event) => { if (event.persisted) loadRelease(); });

// ---- Copy buttons copy the command or the code block beside them ----

async function copyText(button) {
  const holder = button.closest('.command') ?? button.closest('.code-wrap');
  const source = holder.querySelector('code, pre');
  try {
    await navigator.clipboard.writeText(source.textContent);
  } catch {
    getSelection().selectAllChildren(source);
  }
  button.classList.add('copied');
  setTimeout(() => button.classList.remove('copied'), 1400);
}
for (const button of document.querySelectorAll('.copy')) button.addEventListener('click', () => copyText(button));
observeCodeBlocks(page);

// ---- Interactive 3D Prompt Composer ----

const promptForm = document.getElementById('prompt-form');
const promptInput = document.getElementById('prompt-input');
const promptShuffle = document.getElementById('prompt-shuffle');
const promptResult = document.getElementById('prompt-result');
const modeButtons = [...document.querySelectorAll('[data-composer-mode]')];
let composerMode = 'studio';
let shuffleCursor = 0;

function setComposerMode(nextMode) {
  composerMode = nextMode === 'mcp' ? 'mcp' : 'studio';
  for (const button of modeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.composerMode === composerMode));
  }
  if (promptResult && !promptResult.hidden && promptInput?.value.trim()) {
    renderPromptResult(promptInput.value);
  }
}

function renderPromptResult(rawPrompt) {
  if (!promptResult) return;
  const cleanPrompt = rawPrompt.trim();
  if (!cleanPrompt) {
    promptResult.hidden = true;
    promptInput?.focus();
    return;
  }

  const encodedPrompt = encodeURIComponent(cleanPrompt);
  const head = document.createElement('div');
  head.className = 'prompt-result-head';
  head.textContent = composerMode === 'studio'
    ? 'Ready for Crucible Studio'
    : 'Ready for Crucible MCP';

  const quote = document.createElement('p');
  quote.className = 'prompt-result-quote';
  quote.textContent = cleanPrompt;

  const actions = document.createElement('div');
  actions.className = 'prompt-result-actions';

  if (composerMode === 'studio') {
    const installLink = document.createElement('a');
    installLink.className = 'button';
    installLink.href = `/install?mode=desktop&prompt=${encodedPrompt}`;
    installLink.textContent = 'Open in Crucible Studio';

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'button quiet';
    copyButton.append(createCopyIcon(), document.createTextNode('Copy prompt'));
    copyButton.addEventListener('click', () => {
      void copyTextWithFeedback(copyButton, cleanPrompt, 'Copied');
    });

    actions.append(installLink, copyButton);
    promptResult.replaceChildren(head, quote, actions);
  } else {
    const commandRow = document.createElement('div');
    commandRow.className = 'command';
    const commandCode = document.createElement('code');
    commandCode.textContent = MCP_SETUP_COMMAND;
    highlightElement(commandCode, 'shell');
    const commandCopy = document.createElement('button');
    commandCopy.type = 'button';
    commandCopy.className = 'copy';
    commandCopy.setAttribute('aria-label', 'Copy MCP server command');
    commandCopy.append(createCopyIcon());
    commandCopy.addEventListener('click', () => {
      void copyTextWithFeedback(commandCopy, MCP_SETUP_COMMAND, '');
    });
    commandRow.append(commandCode, commandCopy);

    const mcpPayload = `${MCP_SETUP_COMMAND}\n\nPrompt: ${cleanPrompt}`;
    const copyBoth = document.createElement('button');
    copyBoth.type = 'button';
    copyBoth.className = 'button';
    copyBoth.append(createCopyIcon(), document.createTextNode('Copy MCP + prompt'));
    copyBoth.addEventListener('click', () => {
      void copyTextWithFeedback(copyBoth, mcpPayload, 'Copied');
    });

    const installMcp = document.createElement('a');
    installMcp.className = 'button quiet';
    installMcp.href = `/install?mode=mcp&prompt=${encodedPrompt}`;
    installMcp.textContent = 'Open MCP setup';

    actions.append(copyBoth, installMcp);
    promptResult.replaceChildren(head, commandRow, quote, actions);
  }

  promptResult.hidden = false;
}

if (promptForm && promptInput) {
  for (const button of modeButtons) {
    button.addEventListener('click', () => setComposerMode(button.dataset.composerMode));
  }
  if (promptShuffle) {
    promptShuffle.addEventListener('click', () => {
      const currentText = promptInput.value.trim();
      let candidate = SHUFFLE_PROMPTS[shuffleCursor % SHUFFLE_PROMPTS.length];
      shuffleCursor += 1;
      if (candidate === currentText) {
        candidate = SHUFFLE_PROMPTS[shuffleCursor % SHUFFLE_PROMPTS.length];
        shuffleCursor += 1;
      }
      promptInput.value = candidate;
      renderPromptResult(candidate);
      promptInput.focus();
    });
  }
  for (const starter of document.querySelectorAll('.starter-btn')) {
    starter.addEventListener('click', () => {
      const promptText = starter.dataset.prompt ?? '';
      promptInput.value = promptText;
      renderPromptResult(promptText);
    });
  }
  promptInput.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      renderPromptResult(promptInput.value);
    }
  });
  promptForm.addEventListener('submit', (event) => {
    event.preventDefault();
    renderPromptResult(promptInput.value);
  });
}

// ---- The story: beats, scroll progress and the live scene ----

const beats = [...document.querySelectorAll('.beat')];
const heroBeat = beats[0];
const calloutNotes = [...document.querySelectorAll('.callout')];
const leader = document.getElementById('leader');
const cue = document.getElementById('cue');
const canvas = document.getElementById('foundry');

let foundry = null;
let easeUnit = null;
let targetProgress = 0;
let shownProgress = 0;
let storyVisible = true;
let lastTime = performance.now();
let activeBeat = -1;
let plainView = false;

// Scrolls to a point of the story, given as its progress from 0 to 1.
function jumpTo(progress) {
  const travel = story.offsetHeight - window.innerHeight;
  window.scrollTo({ top: window.scrollY + story.getBoundingClientRect().top + travel * progress, behavior: reducedMotion ? 'auto' : 'smooth' });
}
if (cue) {
  cue.addEventListener('click', (event) => {
    event.preventDefault();
    jumpTo(0.2);
  });
}

let lastHeroOpacity = '';
let lastHeroVisibility = '';
let lastLeaderPoints = '';
let lastLeaderEndX = '';
let lastLeaderEndY = '';
let lastLeaderVisibility = '';
let lastCalloutProgress = NaN;
let lastCalloutPlain = null;
let calloutDirty = true;

function fadeHero(progress) {
  const shown = plainView ? 0 : 1 - easeUnit((progress - 0.008) / 0.027);
  const opacity = String(shown);
  const visibility = shown > 0.02 ? 'visible' : 'hidden';
  if (opacity !== lastHeroOpacity) {
    heroBeat.style.opacity = opacity;
    lastHeroOpacity = opacity;
  }
  if (visibility !== lastHeroVisibility) {
    heroBeat.style.visibility = visibility;
    lastHeroVisibility = visibility;
  }
  return plainView ? 0 : 1 - easeUnit((progress - 0.03) / 0.06);
}

// Shows the note of the current beat; a note never sits on the scene, so while any drawn part passes behind it, it steps out.
function pickCallout(progress) {
  let shown = null;
  for (const note of calloutNotes) {
    if (!plainView && progress >= Number(note.dataset.from) && progress <= Number(note.dataset.to)) shown = note;
  }
  for (const note of calloutNotes) {
    if (note.classList.contains('aside')) note.classList.remove('aside');
  }
  if (!shown) return null;
  if (!isCoveredBySubject(shown)) return shown;
  // On a phone the rising mould reaches the bottom edge before the beat ends: the note moves to the free column beside the stream.
  if (compactScreen.matches && shown.hasAttribute('data-aside')) {
    shown.classList.add('aside');
    if (!isCoveredBySubject(shown)) return shown;
    shown.classList.remove('aside');
  }
  return null;
}

function isCoveredBySubject(note) {
  const noteBox = note.getBoundingClientRect();
  return foundry.subjectBoxes().some((box) => !box.name.startsWith('Spark') && box.left < noteBox.right + 4 && box.right > noteBox.left - 4 && box.top < noteBox.bottom + 4 && box.bottom > noteBox.top - 4);
}

function drawLeader(points, endX, endY) {
  const x = String(endX - 3);
  const y = String(endY - 3);
  if (points !== lastLeaderPoints) {
    leader.firstElementChild.setAttribute('points', points);
    lastLeaderPoints = points;
  }
  if (x !== lastLeaderEndX) {
    leader.lastElementChild.setAttribute('x', x);
    lastLeaderEndX = x;
  }
  if (y !== lastLeaderEndY) {
    leader.lastElementChild.setAttribute('y', y);
    lastLeaderEndY = y;
  }
  if (lastLeaderVisibility !== 'visible') {
    leader.style.visibility = 'visible';
    lastLeaderVisibility = 'visible';
  }
}

// Draws the pointer from the note to the thing it names.
function placeCallout(progress) {
  if (!calloutDirty && progress === lastCalloutProgress && plainView === lastCalloutPlain && progress < 0.82) return;
  calloutDirty = false;
  lastCalloutProgress = progress;
  lastCalloutPlain = plainView;
  const shown = pickCallout(progress);
  for (const note of calloutNotes) note.classList.toggle('on', note === shown);
  const fromBelow = compactScreen.matches;
  const anchor = shown ? foundry.anchor(shown.dataset.anchor, fromBelow) : null;
  if (!anchor) {
    if (lastLeaderVisibility !== 'hidden') {
      leader.style.visibility = 'hidden';
      lastLeaderVisibility = 'hidden';
    }
    return;
  }
  const endX = Math.round(anchor[0]);
  if (fromBelow && !shown.classList.contains('aside')) {
    const riseX = Math.round(Math.max(shown.offsetLeft + 10, Math.min(shown.offsetLeft + shown.offsetWidth - 10, anchor[0])));
    const topY = Math.round(Math.min(shown.offsetTop - 16, anchor[1]));
    drawLeader(`${riseX},${shown.offsetTop - 6} ${riseX},${topY} ${endX},${topY}`, endX, topY);
    return;
  }
  const noteBottom = shown.offsetTop + shown.offsetHeight;
  if (shown.classList.contains('aside')) {
    // Beside the stream the pointer ends exactly on the anchor: straight across when it is level with the note, else down or up first.
    const anchorY = Math.round(anchor[1]);
    const noteRight = shown.offsetLeft + shown.offsetWidth;
    const leaveX = Math.round(Math.max(shown.offsetLeft + 10, Math.min(noteRight - 10, endX)));
    if (anchorY >= shown.offsetTop && anchorY <= noteBottom) drawLeader(`${noteRight + 6},${anchorY} ${endX},${anchorY}`, endX, anchorY);
    else if (anchorY > noteBottom) drawLeader(`${leaveX},${noteBottom + 6} ${leaveX},${anchorY} ${endX},${anchorY}`, endX, anchorY);
    else drawLeader(`${leaveX},${shown.offsetTop - 6} ${leaveX},${anchorY} ${endX},${anchorY}`, endX, anchorY);
    return;
  }
  const dropX = Math.round(Math.max(shown.offsetLeft + 10, Math.min(shown.offsetLeft + shown.offsetWidth - 10, anchor[0] + 24)));
  const endY = Math.round(Math.max(noteBottom + 16, anchor[1]));
  drawLeader(`${dropX},${noteBottom + 6} ${dropX},${endY} ${endX},${endY}`, endX, endY);
}

function showBeat(progress) {
  const beatIndex = beatIndexAt(progress);
  if (beatIndex === activeBeat) return;
  activeBeat = beatIndex;
  beats.forEach((beat, index) => beat.classList.toggle('on', index === beatIndex));
}

let lastDrawnProgress = NaN;
let lastIdleDraw = 0;

function drawAt(progress, seconds) {
  showBeat(progress);
  if (!foundry) return;
  lastDrawnProgress = progress;
  foundry.set({ progress, time: seconds });
  foundry.set({ heroAmount: fadeHero(progress), region: narrowScreen.matches ? HERO_REGION_TALL : HERO_REGION_WIDE });
  foundry.draw();
  placeCallout(progress);
}

function readScroll() {
  const travel = story.offsetHeight - window.innerHeight;
  targetProgress = Math.max(0, Math.min(1, -story.getBoundingClientRect().top / Math.max(1, travel)));
  if (cue) cue.classList.toggle('gone', targetProgress > 0.015);
}

let rafHandle = 0;

function scheduleLoop() {
  if (!foundry || rafHandle || document.hidden || !storyVisible) return;
  lastTime = performance.now();
  rafHandle = requestAnimationFrame(loop);
}

function stopLoop() {
  if (!rafHandle) return;
  cancelAnimationFrame(rafHandle);
  rafHandle = 0;
}

function loop(now) {
  rafHandle = 0;
  if (document.hidden || !storyVisible) return;
  const elapsed = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  shownProgress += (targetProgress - shownProgress) * (1 - Math.exp(-elapsed * 9));
  if (Math.abs(targetProgress - shownProgress) < 0.0004) shownProgress = targetProgress;
  const idleOnSoftware = foundry.softwareRenderer && shownProgress === targetProgress && shownProgress === lastDrawnProgress;
  if (!idleOnSoftware) {
    drawAt(shownProgress, now / 1000);
    lastIdleDraw = now;
  } else if (shownProgress >= 0.82 && now - lastIdleDraw >= 66) {
    drawAt(shownProgress, now / 1000);
    lastIdleDraw = now;
  }
  rafHandle = requestAnimationFrame(loop);
}

// The story as five still stages: for reduced motion, a light connection, and when the engine cannot load.
function showStaticStory() {
  story.classList.add('is-static');
}

async function startScene() {
  if (reducedMotion || prefersStillStory({ connection: navigator.connection, deviceMemory: navigator.deviceMemory, search: location.search })) return null;
  try {
    const sceneModule = await import('./landing-scene.js');
    easeUnit = sceneModule.easeUnit;
    return await sceneModule.createFoundry(canvas);
  } catch (error) {
    console.warn('The pour scene could not load:', error.message);
    return null;
  }
}

if (story && canvas) {
  window.addEventListener('scroll', readScroll, { passive: true });
  window.addEventListener('resize', () => {
    calloutDirty = true;
    readScroll();
    if (!foundry) return;
    foundry.resize();
    drawAt(shownProgress, performance.now() / 1000);
  });
  new IntersectionObserver((entries) => {
    storyVisible = entries[0].isIntersecting;
    if (storyVisible) scheduleLoop();
    else stopLoop();
  }).observe(story);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else scheduleLoop();
  });

  showBeat(0);
  foundry = await startScene();
  if (foundry) {
    readScroll();
    shownProgress = targetProgress;
    drawAt(shownProgress, performance.now() / 1000);
    story.classList.add('scene-live');
    scheduleLoop();
  } else {
    showStaticStory();
  }
  // For the checks (scripts/check-landing.mjs): jump to a progress and draw at once, and read what the scene reports.
  window.foundryPage = {
    engine: foundry,
    seek(progress, seconds = 1.3) { targetProgress = progress; shownProgress = progress; drawAt(progress, seconds); },
    settled: () => shownProgress === targetProgress,
    // For the fallback stills: the scene alone, centred, without the hero offset or the notes.
    plain(value) { plainView = value; },
  };
}
window.pageReady = true;

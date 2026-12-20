// What every site page except the home page loads for the shared top bar and footer: the tokens, the fonts, the chrome styles and the
// release commit link in the footer. The home page loads the same styles from landing.js and fills the link itself.
import { initCrucibleBrand } from './brand-host.js';
import './site-tokens.css';
import './brand-fonts.css';
import './site-chrome.css';
import { observeCodeBlocks } from './site-code.js';
import { initNavMenu } from './site-nav-menu.js';

initCrucibleBrand();
if (document.querySelector('.viewer-main, .showcase-frame, main.waterfall')) {
  import('./viewer-controls.js').then(({ installViewerControls }) => installViewerControls());
}
initNavMenu();
observeCodeBlocks();

async function showReleaseCommit() {
  const commitLinks = document.querySelectorAll('[data-release-commit]');
  try {
    const response = await fetch('/release.json', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Release endpoint returned ${response.status}.`);
    const release = await response.json();
    for (const link of commitLinks) {
      link.href = `https://github.com/codepawl/crucible/commit/${release.commit}`;
      link.textContent = `Commit ${String(release.commit).slice(0, 7)}`;
    }
  } catch {
    // The footer link keeps its default target when the release file is missing.
  }
}

showReleaseCommit();

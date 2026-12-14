import './studio-asset-browser-styles.js';
import { hasStudioTab, registerStudioTab } from './studio-registry.js';

// The panel loads on first use, so the Studio entry stays the same size.
function createLazyAssetBrowser(context) {
  const host = context.builders.createElement(context.documentReference, 'div', { className: 'crucible-studio-assets-host' });
  let panel = null;
  let loading = null;
  let disposed = false;
  const sync = () => {
    if (disposed) return;
    if (panel) {
      panel.sync();
      return;
    }
    loading ??= import('./studio-asset-browser.js').then(({ createAssetBrowserPanel }) => {
      if (disposed) return;
      panel = createAssetBrowserPanel(context);
      host.replaceChildren(panel.element);
      panel.sync();
    });
  };
  return { element: host, sync, dispose: () => { disposed = true; panel?.dispose(); } };
}

if (!hasStudioTab('assets')) {
  registerStudioTab({
    id: 'assets',
    label: 'Assets',
    icon: 'box',
    order: 37,
    placement: 'drawer',
    workspaces: ['build'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-assets-body',
    createPanel: context => createLazyAssetBrowser(context),
  });
}

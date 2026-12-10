import { hasStudioTab, registerStudioTab } from './studio-registry.js';

// The panel loads on first use, so the Studio entry stays the same size.
function createLazyMapViewer(context) {
  const host = context.builders.createElement(context.documentReference, 'div', { className: 'crucible-studio-map-host' });
  let panel = null;
  let loading = null;
  let disposed = false;
  const sync = () => {
    if (disposed) return;
    if (panel) {
      panel.sync();
      return;
    }
    if (!loading) {
      loading = import('./studio-map-viewer.js').then(({ createMapViewerPanel }) => {
        if (disposed) return;
        panel = createMapViewerPanel(context);
        host.replaceChildren(panel.element);
        panel.sync();
      });
    }
  };
  return { element: host, sync, dispose: () => { disposed = true; panel?.dispose(); } };
}

if (!hasStudioTab('maps')) {
  registerStudioTab({
    id: 'maps',
    label: 'Map Viewer',
    icon: 'image',
    order: 39,
    placement: 'drawer',
    workspaces: ['build', 'look'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-map-body',
    createPanel: context => createLazyMapViewer(context),
  });
}

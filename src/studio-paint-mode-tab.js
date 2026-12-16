import { hasStudioTab, registerStudioTab } from './studio-registry.js';

function createLazyPaintPanel(context) {
  const host = context.builders.createElement(context.documentReference, 'div', { className: 'crucible-studio-paint-host' });
  let panel = null;
  let loading = null;
  let disposed = false;
  const sync = () => {
    if (disposed) return;
    if (panel) {
      panel.sync?.();
      return;
    }
    if (!loading) {
      loading = import('./studio-paint-mode.js').then(({ createPaintModePanel }) => {
        if (disposed) return;
        panel = createPaintModePanel(context);
        host.replaceChildren(panel.element);
        panel.sync?.();
      });
    }
  };
  return { element: host, sync, dispose: () => { disposed = true; panel?.dispose?.(); } };
}

if (!hasStudioTab('paint')) {
  registerStudioTab({
    id: 'paint',
    label: 'Paint',
    icon: 'edit',
    order: 40,
    placement: 'properties',
    workspaces: ['build', 'look'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-paint-body',
    createPanel: context => createLazyPaintPanel(context),
  });
}

import { hasStudioTab, registerStudioTab } from './studio-registry.js';

function createLazyUvPanel(context) {
  const host = context.builders.createElement(context.documentReference, 'div', { className: 'crucible-studio-uv-host' });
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
      loading = import('./studio-uv-editor.js').then(({ createUvEditorPanel }) => {
        if (disposed) return;
        panel = createUvEditorPanel(context);
        host.replaceChildren(panel.element);
        panel.sync?.();
      });
    }
  };
  return { element: host, sync, dispose: () => { disposed = true; panel?.dispose?.(); } };
}

if (!hasStudioTab('uv')) {
  registerStudioTab({
    id: 'uv',
    label: 'UV Editor',
    icon: 'modifierUvUnwrap',
    order: 38,
    placement: 'drawer',
    workspaces: ['build', 'look'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-uv-body',
    createPanel: context => createLazyUvPanel(context),
  });
}

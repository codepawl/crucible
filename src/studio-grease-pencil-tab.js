import { hasStudioTab, registerStudioTab } from './studio-registry.js';

const TAB_ID = 'greasePencil';

function createLazyGreasePencilPanel(context) {
  const { documentReference, builders } = context;
  const element = builders.createElement(documentReference, 'div', { className: 'crucible-studio-gp-host' });
  element.append(builders.createElement(documentReference, 'p', {
    className: 'crucible-studio-panel-empty',
    textContent: 'Loading Grease Pencil...',
  }));
  let loadedPanel = null;
  let loadPromise = null;
  let disposed = false;

  function ensureLoaded() {
    if (loadedPanel) return Promise.resolve(loadedPanel);
    if (!loadPromise) {
      loadPromise = import('./studio-grease-pencil.js').then(module => {
        if (disposed) return null;
        loadedPanel = module.createGreasePencilPanel(context);
        element.replaceChildren(loadedPanel.element);
        loadedPanel.sync?.();
        return loadedPanel;
      });
    }
    return loadPromise;
  }

  return {
    element,
    sync: () => {
      if (loadedPanel) loadedPanel.sync?.();
      else void ensureLoaded();
    },
    dispose: () => {
      disposed = true;
      loadedPanel?.dispose?.();
    },
    ensureLoaded,
  };
}

if (!hasStudioTab(TAB_ID)) {
  registerStudioTab({
    id: TAB_ID,
    label: 'Grease Pencil',
    icon: 'note',
    order: 46,
    placement: 'drawer',
    workspaces: ['build', 'animate'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-grease-pencil-body',
    createPanel: createLazyGreasePencilPanel,
  });
}

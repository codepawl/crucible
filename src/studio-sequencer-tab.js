import { hasStudioTab, registerStudioTab } from './studio-registry.js';

const TAB_ID = 'sequencer';

function createLazySequencerPanel(context) {
  const { documentReference, builders } = context;
  const element = builders.createElement(documentReference, 'div', { className: 'crucible-studio-sequencer-host' });
  element.append(builders.createElement(documentReference, 'p', {
    className: 'crucible-studio-panel-empty',
    textContent: 'Loading Sequencer...',
  }));
  let loadedPanel = null;
  let loadPromise = null;
  let disposed = false;

  function ensureLoaded() {
    if (loadedPanel) return Promise.resolve(loadedPanel);
    if (!loadPromise) {
      loadPromise = import('./studio-sequencer.js').then(module => {
        if (disposed) return null;
        loadedPanel = module.createSequencerPanel(context);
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
    label: 'Sequencer',
    icon: 'film',
    order: 48,
    placement: 'drawer',
    workspaces: ['look', 'animate'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-sequencer-body',
    createPanel: createLazySequencerPanel,
  });
}

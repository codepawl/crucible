import { hasStudioTab, registerStudioTab } from './studio-registry.js';

function createLazyNodeEditorPanel(context) {
  const { documentReference, builders } = context;
  const element = builders.createElement(documentReference, 'div', { className: 'crucible-studio-nodes-host' });
  let instance = null;
  let loadPromise = null;

  function ensureLoaded() {
    if (!loadPromise) {
      loadPromise = import('./studio-node-editor.js').then(module => {
        instance = module.createNodeEditorPanel(context);
        element.replaceChildren(instance.element);
        instance.sync();
        return instance;
      });
    }
    return loadPromise;
  }

  function sync() {
    if (instance) {
      instance.sync();
      return;
    }
    void ensureLoaded();
  }

  return { element, sync, whenReady: ensureLoaded };
}

if (!hasStudioTab('nodes')) {
  registerStudioTab({
    id: 'nodes',
    label: 'Nodes',
    icon: 'handle',
    order: 42,
    placement: 'drawer',
    workspaces: ['build', 'look'],
    bodyClassName: 'crucible-studio-panel-body crucible-studio-nodes-body',
    createPanel: createLazyNodeEditorPanel,
  });
}

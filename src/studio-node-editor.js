import { loadAgentSceneModules, loadMeshBooleans, meshBooleansLoaded } from './agent-scene-modules.js';
import { hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import {
  AI_NODE_PRESETS,
  AI_PROMPT_LIMIT,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_CARD_WIDTH,
  NODE_CATALOG,
  NODE_DOMAINS,
  NODE_EDITOR_CSS,
  SOCKET_OFFSET_TOP,
  SOCKET_ROW_HEIGHT,
  ZOOM_STEP,
  ensureNodeEditorStyles,
} from './studio-node-editor-catalog.js';
import {
  addNodeToGraph,
  applyAiGraphPreset,
  autoLayoutGraph,
  clamp,
  compileCompositorGraphToLookPatch,
  compileGeometryGraphToOperations,
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileEffectsToCompositorGraph,
  decompileMaterialToGraph,
  decompileNodeToGeometryGraph,
  disconnectInputSocket,
  explainNodeGraph,
  findNode,
  findSocket,
  incomingLinkFor,
  matchPromptToPreset,
  removeLink,
  removeNodeFromGraph,
  roundNumber,
  serializeNodeGraph,
  simplifyNodeGraph,
} from './studio-node-editor-compile.js';

export {
  AI_NODE_PRESETS,
  NODE_CATALOG,
  NODE_DOMAINS,
  NODE_EDITOR_CSS,
  addNodeToGraph,
  applyAiGraphPreset,
  autoLayoutGraph,
  compileCompositorGraphToLookPatch,
  compileGeometryGraphToOperations,
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileEffectsToCompositorGraph,
  decompileMaterialToGraph,
  decompileNodeToGeometryGraph,
  disconnectInputSocket,
  explainNodeGraph,
  removeLink,
  removeNodeFromGraph,
  serializeNodeGraph,
  simplifyNodeGraph,
};
export { canConnectSockets } from './studio-node-editor-compile.js';

// ============================================================================================================
// Interactive Panel
// ============================================================================================================

/** Creates the Unified Interactive Node Graph Editor panel for Studio. */
export function createNodeEditorPanel({ documentReference, controller, announce = () => {}, announceError = () => {}, builders }) {
  const { createElement, createIcon, createIconButton } = builders;
  ensureNodeEditorStyles(documentReference);

  let activeDomain = 'shader';
  const graphs = {
    shader: autoLayoutGraph(decompileMaterialToGraph({})),
    geometry: autoLayoutGraph(decompileNodeToGeometryGraph(controller.exportRecipe(), controller.selectedNodeId)),
    compositor: autoLayoutGraph(decompileEffectsToCompositorGraph(controller.exportRecipe())),
  };
  const syncedKeys = { shader: null, geometry: null, compositor: null };
  let pan = { x: 16, y: 16 };
  let zoom = 1;
  let selectedNodeId = null;
  let connectingFrom = null;
  let pointerPreview = null;
  let paletteOpen = false;
  let isApplying = false;

  const root = createElement(documentReference, 'div', { className: 'crucible-studio-nodes', dataset: { domain: activeDomain } });

  // Top bar: domain switcher + toolbar actions
  const domainButtons = Object.fromEntries(NODE_DOMAINS.map(domain => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      textContent: domain.label,
      dataset: { domainBtn: domain.id },
      attributes: { 'aria-pressed': domain.id === activeDomain ? 'true' : 'false' },
    });
    button.addEventListener('click', () => setDomain(domain.id));
    return [domain.id, button];
  }));
  const domainBar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-domains', attributes: { role: 'group', 'aria-label': 'Node domain' } }, ...Object.values(domainButtons));

  const addButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-nodes-add-btn',
    attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
  }, createIcon(documentReference, 'add'), createElement(documentReference, 'span', { textContent: 'Add Node' }));
  const layoutButton = createIconButton(documentReference, 'grid', 'Auto Layout', { className: 'crucible-studio-nodes-layout-btn' });
  const fitButton = createIconButton(documentReference, 'frame', 'Reset View', { className: 'crucible-studio-nodes-fit-btn' });
  const zoomOutButton = createElement(documentReference, 'button', { type: 'button', textContent: '-', attributes: { 'aria-label': 'Zoom out' } });
  const zoomLabel = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-zoom-label', textContent: '100%' });
  const zoomInButton = createElement(documentReference, 'button', { type: 'button', textContent: '+', attributes: { 'aria-label': 'Zoom in' } });

  const paletteSearch = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-nodes-palette-search',
    placeholder: 'Search nodes...',
    attributes: { 'aria-label': 'Search nodes' },
  });
  const paletteList = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-palette-list' });
  const palette = createElement(documentReference, 'div', {
    className: 'crucible-studio-nodes-palette',
    hidden: true,
    attributes: { role: 'menu', 'aria-label': 'Add Node' },
  }, paletteSearch, paletteList);

  const actionsBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-nodes-actions' },
    addButton,
    layoutButton,
    fitButton,
    zoomOutButton,
    zoomLabel,
    zoomInButton,
    palette,
  );
  const topbar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-topbar' }, domainBar, actionsBar);

  // Target & compile status bar
  const targetLabel = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-target-name' });
  const compileBadge = createElement(documentReference, 'span', { className: 'crucible-studio-nodes-compile-badge', dataset: { state: 'ok' } });
  const targetBar = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-target' }, targetLabel, compileBadge);

  // Canvas viewport with SVG wire overlay + DOM node cards
  const svgNS = 'http://www.w3.org/2000/svg';
  const wireSvg = documentReference.createElementNS(svgNS, 'svg');
  wireSvg.setAttribute('class', 'crucible-studio-nodes-wires');
  const nodesLayer = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-layer' });
  const world = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-world' }, wireSvg, nodesLayer);
  const viewport = createElement(documentReference, 'div', { className: 'crucible-studio-nodes-viewport', dataset: { panning: 'false' } }, world);

  // AI Node Builder & Explainer
  const aiInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-nodes-ai-input',
    placeholder: 'Ask AI to build or explain nodes...',
    attributes: { 'aria-label': 'AI node prompt', maxlength: String(AI_PROMPT_LIMIT) },
  });
  const aiSendButton = createIconButton(documentReference, 'send', 'Run AI builder', { type: 'submit', className: 'crucible-studio-nodes-ai-send' });
  const aiForm = createElement(documentReference, 'form', { className: 'crucible-studio-nodes-ai-row' }, aiInput, aiSendButton);
  const aiStatus = createElement(documentReference, 'p', { className: 'crucible-studio-nodes-ai-status', attributes: { role: 'status' } });
  const aiPresetButtons = AI_NODE_PRESETS.map(preset => {
    const chip = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-nodes-ai-chip',
      textContent: preset.label,
      dataset: { aiPreset: preset.id },
    });
    chip.addEventListener('click', () => runAiPreset(preset.id, preset.label));
    return chip;
  });
  const aiBar = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-nodes-ai' },
    aiForm,
    createElement(documentReference, 'div', { className: 'crucible-studio-nodes-ai-presets' }, ...aiPresetButtons),
    aiStatus,
  );

  root.append(topbar, targetBar, viewport, aiBar);

  function setStatus(ok, text) {
    compileBadge.dataset.state = ok ? 'ok' : 'error';
    compileBadge.replaceChildren(createIcon(documentReference, ok ? 'check' : 'warning'), createElement(documentReference, 'span', { textContent: text }));
  }

  function applyWorldTransform() {
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  function activeTargetContext() {
    const recipe = controller.exportRecipe();
    const selectedNode = recipe.nodes.find(item => item.id === controller.selectedNodeId) ?? null;
    const materialId = selectedNode?.material ?? recipe.materials?.[0]?.id ?? null;
    const material = materialId ? recipe.materials.find(item => item.id === materialId) ?? null : null;
    return { recipe, selectedNode, materialId, material };
  }

  function setPaletteOpen(open) {
    paletteOpen = open;
    palette.hidden = !open;
    addButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      paletteSearch.value = '';
      renderPalette();
      paletteSearch.focus?.();
    }
  }

  function renderPalette() {
    const query = paletteSearch.value.trim().toLowerCase();
    const catalog = NODE_CATALOG[activeDomain] ?? {};
    const items = Object.entries(catalog)
      .filter(([, def]) => !def.locked && (!query || def.title.toLowerCase().includes(query)))
      .map(([type, def]) => {
        const itemButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-nodes-palette-item',
          textContent: def.title,
          dataset: { addNodeType: type },
        });
        itemButton.addEventListener('click', () => {
          const added = addNodeToGraph(graphs[activeDomain], type, { x: 140 + (graphs[activeDomain].nodes.length % 4) * 32, y: 60 + (graphs[activeDomain].nodes.length % 3) * 36 });
          graphs[activeDomain] = added.graph;
          selectedNodeId = added.node.id;
          setPaletteOpen(false);
          renderGraph();
        });
        return itemButton;
      });
    paletteList.replaceChildren(...items);
  }

  function socketAnchor(node, socketId, direction) {
    const def = NODE_CATALOG[activeDomain]?.[node.type];
    const inputs = def?.inputs ?? [];
    const outputs = def?.outputs ?? [];
    const index = direction === 'out'
      ? Math.max(0, outputs.findIndex(item => item.id === socketId))
      : Math.max(0, inputs.findIndex(item => item.id === socketId));
    const rowOffset = direction === 'out' ? index : inputs.length > 0 ? index : 0;
    const y = node.y + SOCKET_OFFSET_TOP + (direction === 'out' ? outputs.length > 0 ? rowOffset : 0 : rowOffset) * SOCKET_ROW_HEIGHT;
    const x = direction === 'out' ? node.x + NODE_CARD_WIDTH : node.x;
    return { x, y };
  }

  function bezierPath(from, to) {
    const span = Math.max(48, Math.abs(to.x - from.x) * 0.5);
    return `M ${from.x + 2000} ${from.y + 2000} C ${from.x + span + 2000} ${from.y + 2000}, ${to.x - span + 2000} ${to.y + 2000}, ${to.x + 2000} ${to.y + 2000}`;
  }

  function renderWires() {
    const graph = graphs[activeDomain];
    const paths = [];
    for (const link of graph.links) {
      const fromNode = findNode(graph, link.fromNode);
      const toNode = findNode(graph, link.toNode);
      if (!fromNode || !toNode) continue;
      const from = socketAnchor(fromNode, link.fromSocket, 'out');
      const to = socketAnchor(toNode, link.toSocket, 'in');
      const socketDefEntry = findSocket(activeDomain, fromNode.type, link.fromSocket, 'out');
      const path = documentReference.createElementNS(svgNS, 'path');
      path.setAttribute('class', 'crucible-studio-nodes-wire');
      path.setAttribute('d', bezierPath(from, to));
      path.setAttribute('data-link-id', link.id);
      path.setAttribute('data-socket-type', socketDefEntry?.type ?? 'float');
      path.addEventListener('click', event => {
        event.stopPropagation();
        graphs[activeDomain] = removeLink(graphs[activeDomain], link.id);
        commitActiveGraph();
        renderGraph();
      });
      paths.push(path);
    }
    if (connectingFrom && pointerPreview) {
      const fromNode = findNode(graph, connectingFrom.nodeId);
      if (fromNode) {
        const from = socketAnchor(fromNode, connectingFrom.socketId, 'out');
        const preview = documentReference.createElementNS(svgNS, 'path');
        preview.setAttribute('class', 'crucible-studio-nodes-wire-preview');
        preview.setAttribute('d', bezierPath(from, pointerPreview));
        paths.push(preview);
      }
    }
    wireSvg.replaceChildren(...paths);
  }

  function renderParamControl(node, field) {
    const value = node.params[field.id] ?? field.fallback;
    let input;
    if (field.control === 'select') {
      input = createElement(
        documentReference,
        'select',
        { attributes: { 'aria-label': `${node.id} ${field.label}` } },
        ...field.choices.map(choice => createElement(documentReference, 'option', { value: choice, textContent: choice === '' ? 'None' : choice })),
      );
      input.value = String(value ?? '');
      input.addEventListener('change', () => updateNodeParam(node.id, field.id, input.value));
    } else if (field.control === 'color') {
      input = createElement(documentReference, 'input', {
        type: 'color',
        value: linearRgbToHex(Array.isArray(value) ? value : [0.7, 0.7, 0.7]),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      input.addEventListener('input', () => updateNodeParam(node.id, field.id, hexToLinearRgb(input.value)));
    } else if (field.control === 'text') {
      input = createElement(documentReference, 'input', {
        type: 'text',
        value: String(value ?? ''),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      input.addEventListener('change', () => updateNodeParam(node.id, field.id, input.value));
    } else {
      input = createElement(documentReference, 'input', {
        type: field.control === 'range' ? 'range' : 'number',
        min: String(field.min ?? -1000),
        max: String(field.max ?? 1000),
        step: String(field.step ?? 0.05),
        value: String(value ?? 0),
        attributes: { 'aria-label': `${node.id} ${field.label}` },
      });
      const eventName = field.control === 'range' ? 'input' : 'change';
      input.addEventListener(eventName, () => {
        const numeric = Number(input.value);
        if (!Number.isFinite(numeric)) return;
        updateNodeParam(node.id, field.id, field.integer ? Math.round(numeric) : numeric);
      });
    }
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-node-param' },
      createElement(documentReference, 'span', { textContent: field.label }),
      input,
    );
  }

  function updateNodeParam(nodeId, paramId, nextValue) {
    const graph = graphs[activeDomain];
    graphs[activeDomain] = {
      ...graph,
      nodes: graph.nodes.map(node => (node.id === nodeId ? { ...node, params: { ...node.params, [paramId]: nextValue } } : node)),
    };
    commitActiveGraph();
  }

  function handleSocketClick(node, socket, direction) {
    if (direction === 'out') {
      if (connectingFrom?.nodeId === node.id && connectingFrom?.socketId === socket.id) {
        connectingFrom = null;
        pointerPreview = null;
      } else {
        connectingFrom = { nodeId: node.id, socketId: socket.id };
      }
      renderGraph();
      return;
    }

    if (connectingFrom) {
      const next = connectSockets(graphs[activeDomain], connectingFrom.nodeId, connectingFrom.socketId, node.id, socket.id);
      if (next !== graphs[activeDomain]) {
        graphs[activeDomain] = next;
        connectingFrom = null;
        pointerPreview = null;
        commitActiveGraph();
        renderGraph();
        return;
      }
      connectingFrom = null;
      pointerPreview = null;
      renderGraph();
      return;
    }

    const existing = incomingLinkFor(graphs[activeDomain], node.id, socket.id);
    if (existing) {
      graphs[activeDomain] = disconnectInputSocket(graphs[activeDomain], node.id, socket.id);
      commitActiveGraph();
      renderGraph();
    }
  }

  function renderGraph() {
    const graph = graphs[activeDomain];
    const catalog = NODE_CATALOG[activeDomain];
    const cards = graph.nodes.map(node => {
      const def = catalog[node.type];
      const deleteButton = def.locked
        ? null
        : createIconButton(documentReference, 'remove', `Delete ${def.title}`, { className: 'crucible-studio-node-delete' });
      if (deleteButton) {
        deleteButton.addEventListener('click', event => {
          event.stopPropagation();
          graphs[activeDomain] = removeNodeFromGraph(graphs[activeDomain], node.id);
          if (selectedNodeId === node.id) selectedNodeId = null;
          commitActiveGraph();
          renderGraph();
        });
      }

      const head = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-node-head' },
        createElement(documentReference, 'span', { className: 'crucible-studio-node-title', textContent: def.title }),
        ...(deleteButton ? [deleteButton] : []),
      );
      head.addEventListener('pointerdown', event => {
        if (event.target === deleteButton || deleteButton?.contains?.(event.target)) return;
        event.stopPropagation();
        selectedNodeId = node.id;
        const startX = event.clientX;
        const startY = event.clientY;
        const originX = node.x;
        const originY = node.y;
        const onMove = moveEvent => {
          const dx = (moveEvent.clientX - startX) / zoom;
          const dy = (moveEvent.clientY - startY) / zoom;
          node.x = Math.round(originX + dx);
          node.y = Math.round(originY + dy);
          card.style.left = `${node.x}px`;
          card.style.top = `${node.y}px`;
          renderWires();
        };
        const onUp = () => {
          documentReference.removeEventListener('pointermove', onMove);
          documentReference.removeEventListener('pointerup', onUp);
        };
        documentReference.addEventListener('pointermove', onMove);
        documentReference.addEventListener('pointerup', onUp);
        for (const sibling of nodesLayer.children) {
          sibling.dataset.selected = sibling === card ? 'true' : 'false';
        }
      });

      const socketRows = [];
      for (const outSocket of def.outputs) {
        const active = connectingFrom?.nodeId === node.id && connectingFrom?.socketId === outSocket.id;
        const dot = createElement(documentReference, 'span', { className: 'crucible-studio-socket-dot', dataset: { socketType: outSocket.type } });
        const socketButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-socket-btn',
          dataset: { socketId: outSocket.id, socketDir: 'out', socketType: outSocket.type, active: active ? 'true' : 'false' },
        }, createElement(documentReference, 'span', { textContent: outSocket.label }), dot);
        socketButton.addEventListener('click', event => {
          event.stopPropagation();
          handleSocketClick(node, outSocket, 'out');
        });
        socketRows.push(createElement(documentReference, 'div', { className: 'crucible-studio-node-socket-row', dataset: { dir: 'out' } }, socketButton));
      }

      for (const inSocket of def.inputs) {
        const dot = createElement(documentReference, 'span', { className: 'crucible-studio-socket-dot', dataset: { socketType: inSocket.type } });
        const socketButton = createElement(documentReference, 'button', {
          type: 'button',
          className: 'crucible-studio-socket-btn',
          dataset: { socketId: inSocket.id, socketDir: 'in', socketType: inSocket.type },
        }, dot, createElement(documentReference, 'span', { textContent: inSocket.label }));
        socketButton.addEventListener('click', event => {
          event.stopPropagation();
          handleSocketClick(node, inSocket, 'in');
        });
        socketRows.push(createElement(documentReference, 'div', { className: 'crucible-studio-node-socket-row', dataset: { dir: 'in' } }, socketButton));
      }

      const paramControls = def.params.map(field => renderParamControl(node, field));
      const body = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-node-body' },
        createElement(documentReference, 'div', { className: 'crucible-studio-node-sockets' }, ...socketRows),
        ...(paramControls.length > 0 ? [createElement(documentReference, 'div', { className: 'crucible-studio-node-params' }, ...paramControls)] : []),
      );

      const card = createElement(
        documentReference,
        'div',
        {
          className: 'crucible-studio-node-card',
          dataset: { nodeId: node.id, nodeType: node.type, category: def.category, selected: selectedNodeId === node.id ? 'true' : 'false' },
        },
        head,
        body,
      );
      card.style.left = `${node.x}px`;
      card.style.top = `${node.y}px`;
      return card;
    });

    nodesLayer.replaceChildren(...cards);
    renderWires();
    applyWorldTransform();
  }

  async function applyWithOnDemandModules(operation, recipeHint) {
    try {
      operation();
    } catch (error) {
      if (/loads on demand/i.test(error.message)) {
        await loadAgentSceneModules(recipeHint);
        operation();
        return;
      }
      throw error;
    }
  }

  function commitActiveGraph() {
    if (isApplying) return;
    isApplying = true;
    try {
      const { recipe, selectedNode, materialId, material } = activeTargetContext();
      if (activeDomain === 'shader') {
        if (!materialId || !material) {
          setStatus(false, 'No material selected');
          return;
        }
        const { materialPatch } = compileShaderGraphToMaterial(graphs.shader, material);
        const updated = { ...structuredClone(material), ...materialPatch, id: materialId };
        if (materialPatch.pattern === null) delete updated.pattern;
        const operations = [{ type: 'remove-material', id: materialId }, { type: 'add-material', material: updated }];
        const run = () => {
          controller.applyImportOperations(operations, { selectNodeId: controller.selectedNodeId, detail: { kind: 'material', materialId } });
          syncedKeys.shader = JSON.stringify({ id: materialId, material: controller.exportRecipe().materials.find(item => item.id === materialId) });
          setStatus(true, 'Synced');
        };
        void applyWithOnDemandModules(run, { materials: [updated] }).catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
        return;
      }

      if (activeDomain === 'geometry') {
        if (!selectedNode) {
          setStatus(false, 'Select an object');
          return;
        }
        const { operations, needsBooleans } = compileGeometryGraphToOperations(graphs.geometry, recipe, selectedNode.id);
        const run = async () => {
          if (needsBooleans && !meshBooleansLoaded()) {
            await loadMeshBooleans();
          }
          await applyWithOnDemandModules(() => {
            controller.applyImportOperations(operations, { selectNodeId: selectedNode.id, detail: { kind: 'topology', nodeId: selectedNode.id } });
          }, { geometries: [{ type: 'mesh', base: { type: 'box' }, stack: [] }] });
          const nextRecipe = controller.exportRecipe();
          const nextNode = nextRecipe.nodes.find(item => item.id === selectedNode.id);
          const nextSpec = nextRecipe.geometries.find(item => item.id === nextNode?.geometry);
          syncedKeys.geometry = JSON.stringify({ id: selectedNode.id, spec: nextSpec, material: nextNode?.material });
          setStatus(true, 'Synced');
        };
        void run().catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
        return;
      }

      if (activeDomain === 'compositor') {
        const patch = compileCompositorGraphToLookPatch(graphs.compositor);
        const run = () => {
          controller.updateLook(patch);
          const nextRecipe = controller.exportRecipe();
          syncedKeys.compositor = JSON.stringify({ effects: nextRecipe.effects, look: nextRecipe.environment?.look, lines: nextRecipe.environment?.lines });
          setStatus(true, 'Synced');
        };
        void applyWithOnDemandModules(run, patch).catch(error => {
          setStatus(false, error.message);
          announceError(error.message);
        });
      }
    } catch (error) {
      setStatus(false, error.message);
    } finally {
      isApplying = false;
    }
  }

  function setDomain(domain) {
    if (!NODE_CATALOG[domain]) return;
    activeDomain = domain;
    root.dataset.domain = domain;
    for (const [id, button] of Object.entries(domainButtons)) {
      button.setAttribute('aria-pressed', id === domain ? 'true' : 'false');
    }
    connectingFrom = null;
    pointerPreview = null;
    setPaletteOpen(false);
    sync();
  }

  function invokeHostAgent(promptText) {
    const ask = globalThis.crucibleShell?.agentContext?.ask;
    const serialized = serializeNodeGraph(graphs[activeDomain]);
    if (typeof ask === 'function') {
      ask({
        prompt: promptText,
        domain: activeDomain,
        graph: serialized,
        items: [{ kind: 'node', id: activeDomain, label: `${activeDomain} node graph` }],
      });
      return true;
    }
    return false;
  }

  function runAiPreset(presetId, promptLabel = '') {
    const result = applyAiGraphPreset(presetId, graphs[activeDomain]);
    if (result.domain !== activeDomain) {
      activeDomain = result.domain;
      root.dataset.domain = activeDomain;
      for (const [id, button] of Object.entries(domainButtons)) {
        button.setAttribute('aria-pressed', id === activeDomain ? 'true' : 'false');
      }
    }
    if (!result.readOnly) {
      graphs[activeDomain] = result.graph;
      commitActiveGraph();
    }
    invokeHostAgent(`${promptLabel || presetId}\n\nDomain: ${activeDomain}\nGraph: ${JSON.stringify(serializeNodeGraph(graphs[activeDomain]))}`);
    aiStatus.textContent = result.message;
    announce(result.message);
    renderGraph();
  }

  aiForm.addEventListener('submit', event => {
    event.preventDefault();
    const text = aiInput.value.trim();
    if (!text) return;
    const serialized = serializeNodeGraph(graphs[activeDomain]);
    const sentToHost = invokeHostAgent(`${text}\n\nDomain: ${activeDomain}\nGraph: ${JSON.stringify(serialized)}`);
    const matchedPreset = matchPromptToPreset(text);
    if (matchedPreset) {
      const result = applyAiGraphPreset(matchedPreset, graphs[activeDomain]);
      if (result.domain !== activeDomain) setDomain(result.domain);
      if (!result.readOnly) {
        graphs[activeDomain] = result.graph;
        commitActiveGraph();
      }
      aiStatus.textContent = result.message;
      announce(result.message);
      renderGraph();
    } else if (sentToHost) {
      aiStatus.textContent = `Sent "${text}" with ${activeDomain} graph (${serialized.nodes.length} nodes) to agent.`;
      announce(`Sent ${activeDomain} node graph prompt to agent`);
    } else {
      const summary = explainNodeGraph(graphs[activeDomain]);
      aiStatus.textContent = `No AI agent host connected. ${summary}`;
      announce(aiStatus.textContent);
    }
    aiInput.value = '';
  });

  // Canvas interactions: pan, zoom, palette, auto-layout
  addButton.addEventListener('click', event => {
    event.stopPropagation();
    setPaletteOpen(!paletteOpen);
  });
  paletteSearch.addEventListener('input', () => renderPalette());
  layoutButton.addEventListener('click', () => {
    graphs[activeDomain] = autoLayoutGraph(graphs[activeDomain]);
    renderGraph();
  });
  fitButton.addEventListener('click', () => {
    pan = { x: 16, y: 16 };
    zoom = 1;
    applyWorldTransform();
  });
  zoomOutButton.addEventListener('click', () => {
    zoom = clamp(roundNumber(zoom - ZOOM_STEP, 2), MIN_ZOOM, MAX_ZOOM);
    applyWorldTransform();
  });
  zoomInButton.addEventListener('click', () => {
    zoom = clamp(roundNumber(zoom + ZOOM_STEP, 2), MIN_ZOOM, MAX_ZOOM);
    applyWorldTransform();
  });

  viewport.addEventListener('wheel', event => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
    zoom = clamp(roundNumber(zoom + factor, 2), MIN_ZOOM, MAX_ZOOM);
    applyWorldTransform();
  });

  viewport.addEventListener('pointerdown', event => {
    setPaletteOpen(false);
    if (event.target !== viewport && event.target !== world && event.target !== wireSvg) return;
    if (connectingFrom) {
      connectingFrom = null;
      pointerPreview = null;
      renderWires();
    }
    viewport.dataset.panning = 'true';
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = pan.x;
    const originY = pan.y;
    const onMove = moveEvent => {
      pan.x = Math.round(originX + (moveEvent.clientX - startX));
      pan.y = Math.round(originY + (moveEvent.clientY - startY));
      applyWorldTransform();
    };
    const onUp = () => {
      viewport.dataset.panning = 'false';
      documentReference.removeEventListener('pointermove', onMove);
      documentReference.removeEventListener('pointerup', onUp);
    };
    documentReference.addEventListener('pointermove', onMove);
    documentReference.addEventListener('pointerup', onUp);
  });

  function sync() {
    const { recipe, selectedNode, materialId, material } = activeTargetContext();
    if (activeDomain === 'shader') {
      targetLabel.textContent = materialId ? `Material: ${materialId}` : 'No material in scene';
      const key = JSON.stringify({ id: materialId, material });
      if (syncedKeys.shader !== key && material) {
        syncedKeys.shader = key;
        graphs.shader = decompileMaterialToGraph(material);
      }
      setStatus(Boolean(material), material ? 'Synced' : 'No material');
    } else if (activeDomain === 'geometry') {
      targetLabel.textContent = selectedNode ? `Object: ${selectedNode.label || selectedNode.id}` : 'No object selected';
      const spec = selectedNode ? recipe.geometries.find(item => item.id === selectedNode.geometry) : null;
      const key = JSON.stringify({ id: selectedNode?.id ?? null, spec, material: selectedNode?.material ?? null });
      if (syncedKeys.geometry !== key) {
        syncedKeys.geometry = key;
        graphs.geometry = decompileNodeToGeometryGraph(recipe, selectedNode?.id ?? null);
      }
      setStatus(Boolean(selectedNode), selectedNode ? 'Synced' : 'Select object');
    } else {
      targetLabel.textContent = 'Scene Compositor';
      const key = JSON.stringify({ effects: recipe.effects, look: recipe.environment?.look, lines: recipe.environment?.lines });
      if (syncedKeys.compositor !== key) {
        syncedKeys.compositor = key;
        graphs.compositor = decompileEffectsToCompositorGraph(recipe);
      }
      setStatus(true, 'Synced');
    }
    renderGraph();
  }

  return {
    element: root,
    sync,
    getDomain: () => activeDomain,
    setDomain,
    getGraph: () => graphs[activeDomain],
    setGraph: nextGraph => {
      graphs[activeDomain] = nextGraph;
      commitActiveGraph();
      renderGraph();
    },
    runAiPreset,
  };
}
